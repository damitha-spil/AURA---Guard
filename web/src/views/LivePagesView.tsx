import * as React from "react";
import {
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  Code2,
  Copy,
  ExternalLink,
  Layers,
  Lock,
  MessageSquare,
  Monitor,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  Sparkles,
  Trash2,
  Unlock,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { EmptyState, Page, PageHeader, TableSkeleton } from "@/components/app/page";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { apiDelete, apiGet, apiPatch, apiPost, apiPut } from "@/lib/api";
import { ago } from "@/lib/pulls";
import { cn } from "@/lib/utils";

type StudioTab = "stage" | "source" | "displays";
type ActionStatus = "pending" | "acked" | "failed";
type ActionFilter = "all" | ActionStatus;

interface LivePage {
  id: string;
  title: string;
  html: string;
  templateId?: string;
  state: Record<string, unknown>;
  revision: number;
  say: string;
  fault?: string | null;
  chatId?: string;
  createdAt?: string;
  updatedAt?: string;
}

interface LiveDisplay {
  id: string;
  name: string;
  agentsAllowed: boolean;
  lockedPageId: string | null;
  activePageId: string | null;
  pairedAt?: string;
  updatedAt?: string;
  lastPushedAt?: string;
  pairCode?: string;
  url?: string;
}

interface LivePageAction {
  id: string;
  pageId: string;
  pageTitle?: string;
  action: string;
  data: Record<string, unknown>;
  status: ActionStatus | string;
  displayId?: string;
  stateRevision?: number;
  fault?: string;
  note?: string;
  createdAt?: string;
  ackedAt?: string;
}

interface LivePageTemplateOption {
  id: string;
  label: string;
  title: string;
  description?: string;
  state: Record<string, unknown>;
  html: string;
}

interface BackendTemplate {
  id: string;
  name?: string;
  description?: string;
  defaultTitle?: string;
  defaultState?: Record<string, unknown>;
  html?: string;
}

interface LivePagesSummaryPayload {
  pages?: LivePage[];
  displays?: LiveDisplay[];
  actions?: LivePageAction[];
  templates?: BackendTemplate[];
}

interface PushSkippedDisplay {
  displayId: string;
  name: string;
  reason: "agents_off" | "locked" | string;
  lockedPageId?: string;
}

interface PushResponsePayload {
  ok?: boolean;
  pageId?: string;
  pushed?: LiveDisplay[];
  skipped?: PushSkippedDisplay[];
}

const ALL_PAGES_FILTER = "__all_pages__";
const ALL_DISPLAYS_PUSH = "__all_displays__";

const TEMPLATE_PICKER_LABELS: Record<string, string> = {
  "pr-review-board": "PR Review Board",
  "qa-signoff": "QA Release Sign-Off",
  "defect-triage": "Defect Triage",
  blank: "Blank Starter",
};

const FALLBACK_TEMPLATES: readonly LivePageTemplateOption[] = [
  {
    id: "pr-review-board",
    label: "PR Review Board",
    title: "PR Review Board",
    state: {
      prTitle: "PR #142 — Harden session auth checks",
      branch: "feat/session-hardening -> main",
      status: "Pending Review",
      checksSummary: "Typecheck passed · Unit tests 48/48 passed",
      approvals: 0,
      lastComment: "Waiting for reviewer feedback.",
    },
    html: `<main><h1>PR Review Board</h1><p data-it-bind="prTitle"></p><div data-it-say></div></main>`,
  },
  {
    id: "qa-signoff",
    label: "QA Release Sign-Off",
    title: "QA Release Sign-Off",
    state: {
      release: "v2.4.0-rc1",
      environment: "staging",
      verdict: "Pending Sign-Off",
      smokePassed: false,
      regressionPassed: false,
      securityPassed: false,
      notes: "",
    },
    html: `<main><h1>QA Release Sign-Off</h1><p data-it-bind="verdict"></p><div data-it-say></div></main>`,
  },
  {
    id: "defect-triage",
    label: "Defect Triage",
    title: "Defect Triage Matrix",
    state: {
      defectId: "DEF-1042",
      summary: "Timeout under concurrent checkout load",
      severity: "high",
      priority: "P1",
      disposition: "open",
      owner: "unassigned",
    },
    html: `<main><h1>Defect Triage Matrix</h1><p data-it-bind="summary"></p><div data-it-say></div></main>`,
  },
  {
    id: "blank",
    label: "Blank Starter",
    title: "Blank Live Page",
    state: {
      heading: "Live Surface Ready",
      counter: 0,
      message: "Press Ping to send an action back to REO.",
    },
    html: `<main><h1 data-it-bind="heading">Live Surface Ready</h1><div data-it-say></div></main>`,
  },
];

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function safeAgo(iso?: string): string {
  return iso ? ago(iso) : "unknown";
}

function displayLabel(d: LiveDisplay): string {
  return d.name?.trim() || d.id;
}

function actionStatusVariant(status: string): "default" | "secondary" | "destructive" | "outline" {
  switch (status) {
    case "acked":
      return "default";
    case "failed":
      return "destructive";
    case "pending":
    default:
      return "secondary";
  }
}

function extractPageFromResponse(data: unknown): LivePage | null {
  if (!isPlainRecord(data)) return null;
  const candidate = isPlainRecord(data.page) ? data.page : data;
  if (typeof candidate.id !== "string" || !candidate.id) return null;
  return {
    id: candidate.id,
    title: typeof candidate.title === "string" ? candidate.title : "Untitled Live Page",
    html: typeof candidate.html === "string" ? candidate.html : "",
    ...(typeof candidate.templateId === "string" ? { templateId: candidate.templateId } : {}),
    state: isPlainRecord(candidate.state) ? candidate.state : {},
    revision: typeof candidate.revision === "number" ? candidate.revision : 1,
    say: typeof candidate.say === "string" ? candidate.say : "",
    ...(candidate.fault === null || typeof candidate.fault === "string" ? { fault: candidate.fault } : {}),
    ...(typeof candidate.chatId === "string" ? { chatId: candidate.chatId } : {}),
    ...(typeof candidate.createdAt === "string" ? { createdAt: candidate.createdAt } : {}),
    ...(typeof candidate.updatedAt === "string" ? { updatedAt: candidate.updatedAt } : {}),
  };
}

function escapeJsonForScript(value: unknown): string {
  return JSON.stringify(value ?? {})
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026");
}

function buildFallbackRenderedHtml(page: LivePage): string {
  const initialStateJson = escapeJsonForScript(page.state ?? {});
  const initialRevision = typeof page.revision === "number" ? page.revision : 0;
  const initialSayJson = escapeJsonForScript(page.say ?? "");
  const bridgeScript = `<script>
(function(){
  var listeners = [];
  var currentState = ${initialStateJson};
  var currentRevision = ${initialRevision};
  var currentSay = ${initialSayJson};
  window.It = window.It || {
    state: currentState,
    revision: currentRevision,
    say: currentSay,
    action: function(action, data){
      window.parent.postMessage({ type: "it:action", pageId: ${escapeJsonForScript(page.id)}, action: String(action || "action"), data: data && typeof data === "object" && !Array.isArray(data) ? data : (data === undefined ? {} : { value: data }), stateRevision: currentRevision }, "*");
    },
    fault: function(message){
      window.parent.postMessage({ type: "it:fault", pageId: ${escapeJsonForScript(page.id)}, message: String(message || "Live page fault"), stateRevision: currentRevision }, "*");
    },
    onState: function(fn){
      if (typeof fn === "function") listeners.push(fn);
    }
  };
  window.addEventListener("message", function(ev){
    if (ev.data && ev.data.type === "it:state") {
      currentState = ev.data.state || {};
      currentRevision = typeof ev.data.revision === "number" ? ev.data.revision : currentRevision;
      window.It.state = currentState;
      window.It.revision = currentRevision;
      for (var i = 0; i < listeners.length; i++) {
        try { listeners[i](currentState, currentRevision); } catch (err) {
          window.parent.postMessage({ type: "it:fault", message: err && err.message ? err.message : String(err) }, "*");
        }
      }
    }
  });
  window.addEventListener("error", function(ev){
    window.parent.postMessage({ type: "it:fault", message: ev.message || "Script error" }, "*");
  });
})();
<\/script>`;

  const rawHtml = page.html || "";
  if (/<head\b[^>]*>/i.test(rawHtml)) {
    return rawHtml.replace(/<head\b[^>]*>/i, (match) => `${match}\n${bridgeScript}`);
  }
  if (/<html\b[^>]*>/i.test(rawHtml)) {
    return rawHtml.replace(/<html\b[^>]*>/i, (match) => `${match}\n<head>${bridgeScript}</head>`);
  }
  return `<!doctype html><html lang="en"><head><meta charset="utf-8" /><title>${page.title.replace(/[<>&]/g, "")}</title>${bridgeScript}</head><body>${rawHtml}</body></html>`;
}

function ActionItemCard({
  action,
  pageTitle,
  busy,
  onSendToChat,
  onAck,
  onFail,
}: {
  action: LivePageAction;
  pageTitle: string;
  busy: boolean;
  onSendToChat: (action: LivePageAction, resolvedPageTitle: string) => void;
  onAck: (action: LivePageAction) => void;
  onFail: (action: LivePageAction) => void;
}) {
  const isPending = action.status === "pending" || !action.status;
  const serializedData = React.useMemo(() => {
    try {
      return JSON.stringify(action.data ?? {}, null, 2);
    } catch {
      return String(action.data ?? "");
    }
  }, [action.data]);

  return (
    <Card size="sm">
      <CardContent className="grid gap-2.5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <Badge variant={actionStatusVariant(action.status)} className="capitalize">
              {action.status || "pending"}
            </Badge>
            <code className="bg-muted rounded px-1.5 py-0.5 font-mono text-xs font-medium">
              {action.action}
            </code>
            <Badge variant="outline" className="max-w-48 truncate text-xs">
              {pageTitle}
            </Badge>
            <span className="text-muted-foreground font-mono text-xs">{action.id}</span>
            {typeof action.stateRevision === "number" && (
              <span className="text-muted-foreground font-mono text-xs">rev {action.stateRevision}</span>
            )}
            {action.createdAt && (
              <span className="text-muted-foreground text-xs">{safeAgo(action.createdAt)}</span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-label={`Send to Chat for ${action.action} (${action.id})`}
              onClick={() => onSendToChat(action, pageTitle)}
            >
              <MessageSquare className="size-3.5" aria-hidden="true" />
              <span>Send to Chat</span>
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={!isPending || busy}
              aria-label={`Ack ${action.action} (${action.id})`}
              onClick={() => onAck(action)}
            >
              <CheckCircle2 className="size-3.5" aria-hidden="true" />
              <span>Ack</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              disabled={!isPending || busy}
              aria-label={`Fail ${action.action} (${action.id})`}
              onClick={() => onFail(action)}
            >
              <XCircle className="size-3.5" aria-hidden="true" />
              <span>Fail</span>
            </Button>
          </div>
        </div>

        {(action.fault || action.note) && (
          <p className="text-destructive text-xs break-words">
            {action.fault || action.note}
          </p>
        )}

        <pre className="bg-muted max-h-32 overflow-auto rounded-lg border p-2.5 font-mono text-xs break-words whitespace-pre-wrap">
          {serializedData}
        </pre>
      </CardContent>
    </Card>
  );
}

export function LivePagesView({
  onOpenWorkspace,
}: {
  onOpenWorkspace: (prompt: string, notice?: string) => void;
}) {
  const baseId = React.useId();
  const [openingBrowser, setOpeningBrowser] = React.useState(false);
  const [firingAction, setFiringAction] = React.useState("");

  const [pages, setPages] = React.useState<LivePage[]>([]);
  const [displays, setDisplays] = React.useState<LiveDisplay[]>([]);
  const [actions, setActions] = React.useState<LivePageAction[]>([]);
  const [templates, setTemplates] = React.useState<readonly LivePageTemplateOption[]>(FALLBACK_TEMPLATES);
  const [renderedHtmlByPage, setRenderedHtmlByPage] = React.useState<Record<string, string>>({});

  const [selectedPageId, setSelectedPageId] = React.useState<string>("");
  const [selectedDisplayId, setSelectedDisplayId] = React.useState<string>("");
  const [templateId, setTemplateId] = React.useState<string>(FALLBACK_TEMPLATES[0].id);

  const [loading, setLoading] = React.useState(true);
  const [refreshing, setRefreshing] = React.useState(false);
  const [loadError, setLoadError] = React.useState("");
  const [activeTab, setActiveTab] = React.useState<StudioTab>("stage");
  const [statusMessage, setStatusMessage] = React.useState("");
  const [renderNonce, setRenderNonce] = React.useState(0);

  // Stage quick controls
  const [sayText, setSayText] = React.useState("");
  const [sayError, setSayError] = React.useState("");
  const [sendingSay, setSendingSay] = React.useState(false);
  const sayInputRef = React.useRef<HTMLInputElement>(null);

  const [stateJson, setStateJson] = React.useState("{}");
  const [stateError, setStateError] = React.useState("");
  const [patchingState, setPatchingState] = React.useState(false);
  const stateTextareaRef = React.useRef<HTMLTextAreaElement>(null);

  const [faultByPage, setFaultByPage] = React.useState<Record<string, string>>({});

  // Top bar mutation flags
  const [creatingPage, setCreatingPage] = React.useState(false);
  const [pushingDisplay, setPushingDisplay] = React.useState(false);

  // Page source tab state
  const [editTitle, setEditTitle] = React.useState("");
  const [editHtml, setEditHtml] = React.useState("");
  const [sourceTitleError, setSourceTitleError] = React.useState("");
  const [savingSource, setSavingSource] = React.useState(false);
  const [deletingPage, setDeletingPage] = React.useState(false);
  const sourceTitleRef = React.useRef<HTMLInputElement>(null);

  // Displays & Actions tab state
  const [pairName, setPairName] = React.useState("");
  const [pairNameError, setPairNameError] = React.useState("");
  const [pairAgentsAllowed, setPairAgentsAllowed] = React.useState(true);
  const [pairingDisplay, setPairingDisplay] = React.useState(false);
  const [latestPairInfo, setLatestPairInfo] = React.useState<LiveDisplay | null>(null);
  const [busyDisplayId, setBusyDisplayId] = React.useState<string | null>(null);
  const pairNameRef = React.useRef<HTMLInputElement>(null);

  const [busyActionId, setBusyActionId] = React.useState<string | null>(null);
  const [actionStatusFilter, setActionStatusFilter] = React.useState<ActionFilter>("all");
  const [actionPageFilter, setActionPageFilter] = React.useState<string>(ALL_PAGES_FILTER);
  const [actionQuery, setActionQuery] = React.useState("");

  const renderPageFromServer = React.useCallback(async (pageId: string) => {
    if (!pageId) return;
    const res = await apiGet<{ html?: string; page?: LivePage }>(
      `/api/live-pages/${encodeURIComponent(pageId)}/render?mode=iframe`,
    );
    if (res.ok && typeof res.data?.html === "string") {
      setRenderedHtmlByPage((prev) => ({ ...prev, [pageId]: res.data.html! }));
      const hydrated = extractPageFromResponse(res.data);
      if (hydrated) {
        setPages((prev) => prev.map((p) => (p.id === hydrated.id ? hydrated : p)));
      }
    }
  }, []);

  const applySummaryPayload = React.useCallback((raw: LivePagesSummaryPayload) => {
    const nextPages = (Array.isArray(raw.pages) ? raw.pages : [])
      .map((p) => extractPageFromResponse(p))
      .filter((p): p is LivePage => p !== null);
    const nextDisplays = Array.isArray(raw.displays) ? raw.displays : [];
    const nextActions = Array.isArray(raw.actions) ? raw.actions : [];

    if (Array.isArray(raw.templates) && raw.templates.length > 0) {
      const mappedTemplates: LivePageTemplateOption[] = raw.templates
        .filter((t) => typeof t.id === "string" && t.id)
        .map((t) => ({
          id: t.id,
          label: TEMPLATE_PICKER_LABELS[t.id] ?? t.name ?? t.defaultTitle ?? t.id,
          title: t.defaultTitle ?? t.name ?? "Untitled Live Page",
          ...(t.description ? { description: t.description } : {}),
          state: isPlainRecord(t.defaultState) ? t.defaultState : {},
          html: typeof t.html === "string" ? t.html : "",
        }));
      if (mappedTemplates.length > 0) {
        setTemplates(mappedTemplates);
        setTemplateId((prev) =>
          mappedTemplates.some((t) => t.id === prev) ? prev : mappedTemplates[0].id,
        );
      }
    }

    setPages(nextPages);
    setDisplays(nextDisplays);
    setActions(nextActions);

    setSelectedPageId((prev) => {
      if (prev && nextPages.some((p) => p.id === prev)) return prev;
      return nextPages[0]?.id ?? "";
    });

    setSelectedDisplayId((prev) => {
      if (prev === ALL_DISPLAYS_PUSH) return prev;
      if (prev && nextDisplays.some((d) => d.id === prev)) return prev;
      return nextDisplays[0]?.id ?? "";
    });
  }, []);

  const loadSummary = React.useCallback(
    async (isRefresh = false) => {
      if (isRefresh) setRefreshing(true);
      const res = await apiGet<LivePagesSummaryPayload>("/api/live-pages/summary");
      if (res.ok && isPlainRecord(res.data)) {
        applySummaryPayload(res.data);
        setLoadError("");
      } else {
        const msg = res.error || "Could not load Live Pages studio summary.";
        setLoadError(msg);
        if (isRefresh) toast.error(msg);
      }
      setLoading(false);
      setRefreshing(false);
    },
    [applySummaryPayload],
  );

  React.useEffect(() => {
    void loadSummary(false);
  }, [loadSummary]);

  const selectedPage = React.useMemo(
    () => pages.find((p) => p.id === selectedPageId) ?? null,
    [pages, selectedPageId],
  );

  // Sync editor buffers when active page changes
  React.useEffect(() => {
    if (!selectedPage) {
      setEditTitle("");
      setEditHtml("");
      setStateJson("{}");
      setSayText("");
      return;
    }
    setEditTitle(selectedPage.title);
    setEditHtml(selectedPage.html);
    setStateJson(JSON.stringify(selectedPage.state ?? {}, null, 2));
    setSayText(selectedPage.say || "");
    setSourceTitleError("");
    setStateError("");
    setSayError("");
  }, [selectedPageId, selectedPage?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Fetch server-rendered sandboxed HTML when selecting a page (or when cache is missing)
  React.useEffect(() => {
    if (!selectedPageId) return;
    if (renderedHtmlByPage[selectedPageId]) return;
    void renderPageFromServer(selectedPageId);
  }, [selectedPageId, renderedHtmlByPage, renderPageFromServer]);

  const refreshActions = React.useCallback(async () => {
    const res = await apiGet<{ actions?: LivePageAction[] }>("/api/live-pages/actions");
    if (res.ok && Array.isArray(res.data?.actions)) {
      setActions(res.data.actions);
      return;
    }
    const summaryRes = await apiGet<LivePagesSummaryPayload>("/api/live-pages/summary");
    if (summaryRes.ok && Array.isArray(summaryRes.data?.actions)) {
      setActions(summaryRes.data.actions);
    }
  }, []);

  const renderedHtml = React.useMemo(() => {
    if (!selectedPage) return "";
    return renderedHtmlByPage[selectedPage.id] ?? buildFallbackRenderedHtml(selectedPage);
  }, [selectedPage, renderedHtmlByPage]);

  const activeFault = selectedPage
    ? (faultByPage[selectedPage.id] ?? selectedPage.fault ?? "")
    : "";

  const pageTitleMap = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const p of pages) map.set(p.id, p.title);
    return map;
  }, [pages]);

  const pendingActionsForActivePage = React.useMemo(() => {
    if (!selectedPage) return [];
    return actions.filter(
      (a) => (a.status === "pending" || !a.status) && a.pageId === selectedPage.id,
    );
  }, [actions, selectedPage]);

  const totalPendingCount = React.useMemo(
    () => actions.filter((a) => a.status === "pending" || !a.status).length,
    [actions],
  );

  const filteredActionsLog = React.useMemo(() => {
    const q = actionQuery.trim().toLowerCase();
    return actions.filter((a) => {
      const status = a.status || "pending";
      if (actionStatusFilter !== "all" && status !== actionStatusFilter) return false;
      if (actionPageFilter !== ALL_PAGES_FILTER && a.pageId !== actionPageFilter) return false;
      if (q) {
        const title = pageTitleMap.get(a.pageId) ?? a.pageTitle ?? "";
        const hay = `${a.id} ${a.action} ${title} ${JSON.stringify(a.data ?? {})}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [actions, actionStatusFilter, actionPageFilter, actionQuery, pageTitleMap]);

  async function handleRefresh() {
    await loadSummary(true);
    if (selectedPageId) {
      await renderPageFromServer(selectedPageId);
    }
  }

  async function handleCreateFromTemplate() {
    const tpl = templates.find((t) => t.id === templateId) ?? templates[0] ?? FALLBACK_TEMPLATES[0];
    setCreatingPage(true);
    const res = await apiPost<unknown>("/api/live-pages", {
      templateId: tpl.id,
    });
    setCreatingPage(false);

    if (!res.ok) {
      toast.error(res.error || `Could not create "${tpl.label}" page.`);
      return;
    }

    const created = extractPageFromResponse(res.data);
    if (created) {
      setPages((prev) => [created, ...prev.filter((p) => p.id !== created.id)]);
      setSelectedPageId(created.id);
      setActiveTab("stage");
      await renderPageFromServer(created.id);
      setRenderNonce((n) => n + 1);
    }
    toast.success(`Created "${created?.title ?? tpl.title}" from ${tpl.label}.`);
    setStatusMessage(`Created ${created?.title ?? tpl.title}`);
    await loadSummary(false);
  }

  async function handlePushToDisplay() {
    if (!selectedPage || !selectedDisplayId) return;
    const pushAll = selectedDisplayId === ALL_DISPLAYS_PUSH;
    const targetDisplay = pushAll ? null : displays.find((d) => d.id === selectedDisplayId) ?? null;
    if (!pushAll && !targetDisplay) return;

    setPushingDisplay(true);
    const res = await apiPost<PushResponsePayload>(
      `/api/live-pages/${encodeURIComponent(selectedPage.id)}/push`,
      pushAll ? { everywhere: true } : { displayId: targetDisplay!.id },
    );
    setPushingDisplay(false);

    if (!res.ok) {
      toast.error(res.error || "Could not push page to display.");
      return;
    }

    const pushedList = Array.isArray(res.data?.pushed) ? res.data.pushed : [];
    const skippedList = Array.isArray(res.data?.skipped) ? res.data.skipped : [];

    if (pushedList.length > 0) {
      const targetNames = pushedList.map((d) => displayLabel(d)).join(", ");
      const msg = `Pushed "${selectedPage.title}" to ${targetNames}.`;
      toast.success(msg);
      setStatusMessage(msg);
    }
    if (skippedList.length > 0) {
      const first = skippedList[0]!;
      const reasonText =
        first.reason === "agents_off"
          ? `${first.name} has Agents Allowed disabled.`
          : first.reason === "locked"
            ? `${first.name} is locked to ${pageTitleMap.get(first.lockedPageId || "") ?? first.lockedPageId ?? "another page"}.`
            : `${first.name} skipped push.`;
      toast.warning(skippedList.length > 1 ? `${skippedList.length} display(s) skipped (${reasonText})` : reasonText);
      if (pushedList.length === 0) setStatusMessage(reasonText);
    }
    await loadSummary(false);
  }

  async function handleSaySubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedPage) return;
    const trimmed = sayText.trim();
    if (!trimmed) {
      setSayError("Enter a message for the Agent Say banner.");
      sayInputRef.current?.focus();
      return;
    }
    setSayError("");
    setSendingSay(true);
    const res = await apiPost<unknown>(
      `/api/live-pages/${encodeURIComponent(selectedPage.id)}/say`,
      { message: trimmed, say: trimmed },
    );
    setSendingSay(false);

    if (!res.ok) {
      toast.error(res.error || "Could not update Agent Say banner.");
      return;
    }

    const updated = extractPageFromResponse(res.data);
    const nextSay = updated?.say ?? trimmed;
    setPages((prev) =>
      prev.map((p) => (p.id === selectedPage.id ? { ...p, ...(updated ?? {}), say: nextSay } : p)),
    );
    toast.success("Updated Agent Say banner.");
    setStatusMessage(`Agent say updated: ${nextSay}`);
  }

  async function handleClearSay() {
    if (!selectedPage) return;
    setSendingSay(true);
    const res = await apiPost<unknown>(
      `/api/live-pages/${encodeURIComponent(selectedPage.id)}/say`,
      { message: "", say: "" },
    );
    setSendingSay(false);

    if (!res.ok) {
      toast.error(res.error || "Could not clear Agent Say banner.");
      return;
    }
    setSayText("");
    setPages((prev) =>
      prev.map((p) => (p.id === selectedPage.id ? { ...p, say: "" } : p)),
    );
    toast.success("Cleared Agent Say banner.");
  }

  async function handleDismissFault() {
    if (!selectedPage) return;
    setFaultByPage((prev) => {
      const next = { ...prev };
      delete next[selectedPage.id];
      return next;
    });
    setPages((prev) =>
      prev.map((p) => (p.id === selectedPage.id ? { ...p, fault: null } : p)),
    );
    await apiPut(`/api/live-pages/${encodeURIComponent(selectedPage.id)}`, { fault: null });
  }

  async function handleStatePatchSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedPage) return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(stateJson);
    } catch {
      setStateError("State patch must be valid JSON.");
      stateTextareaRef.current?.focus();
      return;
    }

    if (!isPlainRecord(parsed)) {
      setStateError('State patch must be a JSON object (for example, { "status": "approved" }).');
      stateTextareaRef.current?.focus();
      return;
    }

    setStateError("");
    setPatchingState(true);
    const res = await apiPatch<unknown>(
      `/api/live-pages/${encodeURIComponent(selectedPage.id)}/state`,
      { patch: parsed },
    );
    setPatchingState(false);

    if (!res.ok) {
      toast.error(res.error || "Could not patch live page state.");
      return;
    }

    const dataObj = isPlainRecord(res.data) ? res.data : {};
    const pageFromRes = extractPageFromResponse(dataObj);
    const nextState = isPlainRecord(dataObj.state)
      ? dataObj.state
      : pageFromRes?.state && isPlainRecord(pageFromRes.state)
        ? pageFromRes.state
        : { ...(selectedPage.state ?? {}), ...parsed };
    const nextRevision =
      typeof dataObj.revision === "number"
        ? dataObj.revision
        : typeof pageFromRes?.revision === "number"
          ? pageFromRes.revision
          : (selectedPage.revision ?? 0) + 1;

    setPages((prev) =>
      prev.map((p) =>
        p.id === selectedPage.id ? { ...p, state: nextState, revision: nextRevision } : p,
      ),
    );
    setStateJson(JSON.stringify(nextState, null, 2));

    const msg = `Patched It.state (revision ${nextRevision}).`;
    toast.success(msg);
    setStatusMessage(msg);
  }

  async function handleOpenInBrowser() {
    if (!selectedPage) return;
    setOpeningBrowser(true);
    const res = await apiPost<{ url?: string; error?: string }>(
      `/api/live-pages/${encodeURIComponent(selectedPage.id)}/open`,
      {},
    );
    setOpeningBrowser(false);
    if (!res.ok) {
      toast.error(res.error || "Could not open live page in browser.");
      return;
    }
    const url = res.data?.url || `/live/${selectedPage.id}`;
    toast.success(`Opened interactive page in browser (${url}).`);
    setStatusMessage(`Opened ${url} in browser.`);
  }

  async function handleTriggerQuickAction(actionName: string, data: Record<string, unknown> = {}) {
    if (!selectedPage) return;
    setFiringAction(actionName);
    const res = await apiPost<{ action?: LivePageAction; conflictMessage?: string }>(
      `/api/live-pages/${encodeURIComponent(selectedPage.id)}/action`,
      {
        action: actionName,
        data,
        stateRevision: selectedPage.revision ?? 0,
      },
    );
    setFiringAction("");
    if (!res.ok) {
      toast.error(res.error || `Failed to dispatch action: ${actionName}`);
      return;
    }
    toast.success(`Action queued: ${actionName}`);
    if (res.data?.conflictMessage) {
      toast.warning(res.data.conflictMessage);
    }
    setStatusMessage(`Action queued: ${actionName}`);
    await refreshActions();
  }

  async function handleSaveSource(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedPage) return;

    const trimmedTitle = editTitle.trim();
    if (!trimmedTitle) {
      setSourceTitleError("Page title is required.");
      sourceTitleRef.current?.focus();
      return;
    }

    setSourceTitleError("");
    setSavingSource(true);
    const res = await apiPut<unknown>(
      `/api/live-pages/${encodeURIComponent(selectedPage.id)}`,
      { title: trimmedTitle, html: editHtml },
    );
    setSavingSource(false);

    if (!res.ok) {
      toast.error(res.error || "Could not save page source.");
      return;
    }

    const updated = extractPageFromResponse(res.data);
    setPages((prev) =>
      prev.map((p) =>
        p.id === selectedPage.id
          ? {
              ...p,
              ...(updated ?? {}),
              title: updated?.title ?? trimmedTitle,
              html: updated?.html ?? editHtml,
              fault: null,
            }
          : p,
      ),
    );
    setFaultByPage((prev) => {
      const next = { ...prev };
      delete next[selectedPage.id];
      return next;
    });
    await renderPageFromServer(selectedPage.id);
    setRenderNonce((n) => n + 1);
    toast.success(`Saved "${trimmedTitle}" and re-rendered live stage.`);
    setStatusMessage(`Saved ${trimmedTitle} and re-rendered stage.`);
  }

  async function handleDeletePage() {
    if (!selectedPage) return;
    setDeletingPage(true);
    const res = await apiDelete(`/api/live-pages/${encodeURIComponent(selectedPage.id)}`);
    setDeletingPage(false);

    if (!res.ok) {
      toast.error(res.error || "Could not delete live page.");
      return;
    }

    const deletedId = selectedPage.id;
    const deletedTitle = selectedPage.title;
    const remaining = pages.filter((p) => p.id !== deletedId);
    setPages(remaining);
    setRenderedHtmlByPage((prev) => {
      const next = { ...prev };
      delete next[deletedId];
      return next;
    });
    setSelectedPageId(remaining[0]?.id ?? "");
    setActiveTab("stage");
    toast.success(`Deleted "${deletedTitle}".`);
    setStatusMessage(`Deleted ${deletedTitle}`);
    await loadSummary(false);
  }

  async function handleAckAction(action: LivePageAction, failed: boolean) {
    setBusyActionId(action.id);
    const targetStatus: ActionStatus = failed ? "failed" : "acked";

    const res = await apiPost<{ action?: LivePageAction }>(
      `/api/live-pages/actions/${encodeURIComponent(action.id)}/ack`,
      { failed },
    );
    setBusyActionId(null);

    if (!res.ok) {
      toast.error(res.error || `Could not mark action ${targetStatus}.`);
      return;
    }

    setActions((prev) =>
      prev.map((a) =>
        a.id === action.id ? { ...a, ...(res.data?.action ?? {}), status: targetStatus } : a,
      ),
    );
    const label = failed
      ? `Marked action "${action.action}" failed.`
      : `Acknowledged action "${action.action}".`;
    toast.success(label);
    setStatusMessage(label);
  }

  function handleSendActionToChat(action: LivePageAction, resolvedTitle: string) {
    onOpenWorkspace(
      "[LivePage] " +
        resolvedTitle +
        " -> " +
        action.action +
        " [action " +
        action.id +
        "]\nData: " +
        JSON.stringify(action.data ?? {}),
    );
  }

  async function handlePairDisplay(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = pairName.trim();
    if (!trimmed) {
      setPairNameError("Display name is required.");
      pairNameRef.current?.focus();
      return;
    }
    setPairNameError("");
    setPairingDisplay(true);
    const res = await apiPost<{ display?: LiveDisplay }>(
      "/api/live-pages/displays/pair",
      { name: trimmed },
    );

    let createdDisplay = res.ok && isPlainRecord(res.data?.display)
      ? (res.data.display as unknown as LiveDisplay)
      : null;

    if (createdDisplay && !pairAgentsAllowed) {
      const patchRes = await apiPatch<{ display?: LiveDisplay }>(
        `/api/live-pages/displays/${encodeURIComponent(createdDisplay.id)}`,
        { agentsAllowed: false },
      );
      if (patchRes.ok && isPlainRecord(patchRes.data?.display)) {
        createdDisplay = patchRes.data.display as unknown as LiveDisplay;
      } else {
        createdDisplay = { ...createdDisplay, agentsAllowed: false };
      }
    }
    setPairingDisplay(false);

    if (!res.ok) {
      toast.error(res.error || "Could not pair display.");
      return;
    }

    if (createdDisplay) {
      setLatestPairInfo(createdDisplay);
      setDisplays((prev) => [createdDisplay!, ...prev.filter((d) => d.id !== createdDisplay!.id)]);
      setSelectedDisplayId((prev) => prev || createdDisplay!.id);
    }
    setPairName("");
    toast.success(`Paired display "${trimmed}".`);
    setStatusMessage(`Paired display ${trimmed}`);
    await loadSummary(false);
  }

  async function handlePatchDisplay(
    display: LiveDisplay,
    patch: { agentsAllowed?: boolean; lockedPageId?: string | null },
  ) {
    setBusyDisplayId(display.id);
    const res = await apiPatch<{ display?: LiveDisplay }>(
      `/api/live-pages/displays/${encodeURIComponent(display.id)}`,
      patch,
    );
    setBusyDisplayId(null);

    if (!res.ok) {
      toast.error(res.error || `Could not update display "${displayLabel(display)}".`);
      return;
    }

    setDisplays((prev) =>
      prev.map((d) =>
        d.id === display.id
          ? {
              ...d,
              ...(isPlainRecord(res.data?.display) ? res.data.display : {}),
              ...patch,
            }
          : d,
      ),
    );
    const summaryText =
      patch.agentsAllowed !== undefined
        ? `Agents ${patch.agentsAllowed ? "allowed" : "blocked"} on ${displayLabel(display)}.`
        : patch.lockedPageId
          ? `Locked ${displayLabel(display)} to active page.`
          : `Unlocked ${displayLabel(display)}.`;
    toast.success(summaryText);
    setStatusMessage(summaryText);
  }

  async function handleDeleteDisplay(display: LiveDisplay) {
    setBusyDisplayId(display.id);
    const res = await apiDelete(`/api/live-pages/displays/${encodeURIComponent(display.id)}`);
    setBusyDisplayId(null);

    if (!res.ok) {
      toast.error(res.error || `Could not remove display "${displayLabel(display)}".`);
      return;
    }

    const remaining = displays.filter((d) => d.id !== display.id);
    setDisplays(remaining);
    if (selectedDisplayId === display.id) {
      setSelectedDisplayId(remaining[0]?.id ?? "");
    }
    toast.success(`Deleted display "${displayLabel(display)}".`);
    setStatusMessage(`Deleted display ${displayLabel(display)}`);
  }

  async function handleCopyText(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`Copied ${label}.`);
    } catch {
      toast.error(`Could not copy ${label}.`);
    }
  }

  if (loading) {
    return (
      <Page>
        <PageHeader
          title="Live Pages Studio"
          description="Interactive sandboxed HTML stages, live It.state patching, paired displays, and action routing."
        />
        <TableSkeleton rows={6} />
      </Page>
    );
  }

  return (
    <Page>
      <PageHeader
        title="Live Pages Studio"
        description="Build interactive HTML boards rendered in a strict sandbox, patch It.state in real time, push to paired displays, and route user actions back to SPIL REO chat."
        actions={
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void handleRefresh()}
            disabled={refreshing}
          >
            <RefreshCw className={cn("size-3.5", refreshing && "animate-spin")} aria-hidden="true" />
            <span>{refreshing ? "Refreshing..." : "Refresh"}</span>
          </Button>
        }
      />

      <div role="status" aria-live="polite" className="sr-only">
        {statusMessage}
      </div>

      {loadError && (
        <div
          role="alert"
          className="border-destructive/40 bg-destructive/10 text-destructive flex flex-wrap items-center justify-between gap-2 rounded-2xl border px-4 py-3 text-sm"
        >
          <span>{loadError}</span>
          <Button type="button" size="sm" variant="outline" onClick={() => void handleRefresh()}>
            Retry
          </Button>
        </div>
      )}

      {/* Top Bar: Page Selector, New Page Template Picker, Displays Quick-Push */}
      <Card size="sm">
        <CardContent className="grid gap-4 lg:grid-cols-3">
          {/* Active Page Selector */}
          <div className="grid gap-1.5">
            <Label htmlFor={`${baseId}-page-select`} className="text-xs">
              Active Page ({pages.length})
            </Label>
            <Select
              value={selectedPageId}
              onValueChange={setSelectedPageId}
              disabled={pages.length === 0}
            >
              <SelectTrigger id={`${baseId}-page-select`} className="w-full">
                <SelectValue placeholder={pages.length === 0 ? "No pages yet" : "Select a live page"} />
              </SelectTrigger>
              <SelectContent>
                {pages.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.title}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* New Page Template Picker */}
          <div className="grid gap-1.5">
            <Label htmlFor={`${baseId}-template-select`} className="text-xs">
              New Page Template
            </Label>
            <div className="flex items-center gap-2">
              <Select value={templateId} onValueChange={setTemplateId}>
                <SelectTrigger id={`${baseId}-template-select`} className="min-w-0 flex-1">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {templates.map((t) => (
                    <SelectItem key={t.id} value={t.id}>
                      {t.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button
                type="button"
                size="sm"
                disabled={creatingPage}
                onClick={() => void handleCreateFromTemplate()}
              >
                <Plus className="size-3.5" aria-hidden="true" />
                <span>{creatingPage ? "Creating..." : "New Page"}</span>
              </Button>
            </div>
          </div>

          {/* Quick-Push to Display */}
          <div className="grid gap-1.5">
            <Label htmlFor={`${baseId}-push-display-select`} className="text-xs">
              Quick-Push Display ({displays.length})
            </Label>
            <div className="flex items-center gap-2">
              <Select
                value={selectedDisplayId}
                onValueChange={setSelectedDisplayId}
                disabled={displays.length === 0}
              >
                <SelectTrigger id={`${baseId}-push-display-select`} className="min-w-0 flex-1">
                  <SelectValue placeholder={displays.length === 0 ? "No paired displays" : "Select display"} />
                </SelectTrigger>
                <SelectContent>
                  {displays.length > 1 && (
                    <SelectItem value={ALL_DISPLAYS_PUSH}>All paired displays</SelectItem>
                  )}
                  {displays.map((d) => (
                    <SelectItem key={d.id} value={d.id}>
                      {displayLabel(d)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={!selectedPage || !selectedDisplayId || pushingDisplay}
                onClick={() => void handlePushToDisplay()}
              >
                <Send className="size-3.5" aria-hidden="true" />
                <span>{pushingDisplay ? "Pushing..." : "Push to Display"}</span>
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as StudioTab)} className="min-w-0 gap-4">
        <TabsList aria-label="Live Pages sections" className="max-w-full justify-start overflow-x-auto">
          <TabsTrigger value="stage" className="shrink-0">
            <Play className="size-3.5" aria-hidden="true" />
            <span>Live Stage</span>
            {pendingActionsForActivePage.length > 0 && (
              <Badge variant="secondary" className="ml-1 tabular-nums">
                {pendingActionsForActivePage.length}
              </Badge>
            )}
          </TabsTrigger>
          <TabsTrigger value="source" className="shrink-0">
            <Code2 className="size-3.5" aria-hidden="true" />
            <span>Page Source</span>
          </TabsTrigger>
          <TabsTrigger value="displays" className="shrink-0">
            <Monitor className="size-3.5" aria-hidden="true" />
            <span>Displays &amp; Actions ({displays.length} / {totalPendingCount})</span>
          </TabsTrigger>
        </TabsList>

        {/* Tab 1: Live Stage */}
        <TabsContent value="stage">
          {!selectedPage ? (
            <EmptyState
              icon={Layers}
              title="No live page selected"
              description="Choose a starter template above and click New Page to create your first interactive Live Page."
              action={
                <Button type="button" size="sm" onClick={() => void handleCreateFromTemplate()} disabled={creatingPage}>
                  <Plus className="size-3.5" aria-hidden="true" />
                  <span>{creatingPage ? "Creating..." : "Create PR Review Board"}</span>
                </Button>
              }
            />
          ) : (
            <div className="grid min-w-0 gap-4">
              {/* Say Banner */}
              {selectedPage.say && (
                <div
                  role="status"
                  className="bg-primary/10 border-primary/30 flex flex-wrap items-center justify-between gap-2 rounded-2xl border px-4 py-3 text-sm"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <Bot className="text-primary size-4 shrink-0" aria-hidden="true" />
                    <span className="font-medium">Agent says:</span>
                    <span className="break-words">{selectedPage.say}</span>
                  </div>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={sendingSay}
                    onClick={() => void handleClearSay()}
                  >
                    Clear
                  </Button>
                </div>
              )}

              {/* Fault Banner */}
              {activeFault && (
                <div
                  role="alert"
                  className="border-destructive/50 bg-destructive/10 text-destructive flex flex-wrap items-center justify-between gap-2 rounded-2xl border px-4 py-3 text-sm"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
                    <span className="font-medium">Live Page Fault:</span>
                    <span className="break-words">{activeFault}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() =>
                        onOpenWorkspace(
                          `[LivePage Fault] ${selectedPage.title} (${selectedPage.id})\nError: ${activeFault}`,
                        )
                      }
                    >
                      <MessageSquare className="size-3" aria-hidden="true" />
                      <span>Send to Chat</span>
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={() => void handleDismissFault()}
                    >
                      Dismiss
                    </Button>
                  </div>
                </div>
              )}

              {/* Stage + Quick Controls */}
              <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
                {/* Pure-React Interactive Surface Stage */}
                <Card size="sm" className="min-w-0">
                  <CardHeader className="pb-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <CardTitle className="truncate text-sm">{selectedPage.title}</CardTitle>
                        <Badge variant="outline" className="font-mono text-[11px]">
                          rev {selectedPage.revision ?? 0}
                        </Badge>
                        <Badge variant="secondary" className="font-mono text-[11px]">
                          /live/{selectedPage.id}
                        </Badge>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          onClick={() => {
                            void renderPageFromServer(selectedPage.id);
                            void refreshActions();
                            setRenderNonce((n) => n + 1);
                          }}
                        >
                          <RotateCcw className="size-3" aria-hidden="true" />
                          <span>Sync Stage</span>
                        </Button>
                        <Button
                          type="button"
                          size="xs"
                          variant="default"
                          disabled={openingBrowser}
                          onClick={() => void handleOpenInBrowser()}
                        >
                          <ExternalLink className="size-3" aria-hidden="true" />
                          <span>
                            {openingBrowser ? "Opening..." : "Open Interactive Page in Browser"}
                          </span>
                        </Button>
                      </div>
                    </div>
                  </CardHeader>
                  <CardContent className="grid gap-3">
                    <div className="rounded-xl border bg-muted/20 p-3 text-xs text-muted-foreground">
                      <p>
                        Full interactive HTML/CSS/JS surfaces run at{" "}
                        <code className="font-mono text-foreground">/live/{selectedPage.id}</code>{" "}
                        with the <code className="font-mono text-foreground">It</code> SDK
                        (<code className="font-mono">It.state</code>,{" "}
                        <code className="font-mono">It.action</code>,{" "}
                        <code className="font-mono">It.stage</code>,{" "}
                        <code className="font-mono">It.commit</code>) and 2s pulse sync.
                      </p>
                    </div>

                    <div className="grid gap-2 sm:grid-cols-2">
                      {Object.entries(selectedPage.state ?? {}).length === 0 ? (
                        <div className="rounded-lg border border-dashed p-4 text-xs text-muted-foreground sm:col-span-2">
                          No <code className="font-mono">It.state</code> keys yet. Patch state on
                          the right or let an agent call <code className="font-mono">live_page_patch</code>.
                        </div>
                      ) : (
                        Object.entries(selectedPage.state ?? {}).map(([key, value]) => (
                          <div
                            key={`${key}-${renderNonce}`}
                            className="rounded-lg border bg-card/60 p-2.5"
                          >
                            <div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                              {key}
                            </div>
                            <div className="mt-1 break-words font-mono text-xs text-foreground">
                              {typeof value === "string" ? value : JSON.stringify(value)}
                            </div>
                          </div>
                        ))
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 border-t pt-3">
                      <span className="text-xs font-medium text-muted-foreground">
                        Quick It.action:
                      </span>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={Boolean(firingAction)}
                        onClick={() =>
                          void handleTriggerQuickAction("approve", {
                            source: "studio",
                            revision: selectedPage.revision ?? 0,
                          })
                        }
                      >
                        <CheckCircle2 className="size-3 text-emerald-500" aria-hidden="true" />
                        <span>Approve</span>
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={Boolean(firingAction)}
                        onClick={() =>
                          void handleTriggerQuickAction("request_changes", {
                            source: "studio",
                            revision: selectedPage.revision ?? 0,
                          })
                        }
                      >
                        <AlertTriangle className="size-3 text-amber-500" aria-hidden="true" />
                        <span>Request Changes</span>
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={Boolean(firingAction)}
                        onClick={() =>
                          void handleTriggerQuickAction("flag_blocker", {
                            source: "studio",
                            revision: selectedPage.revision ?? 0,
                          })
                        }
                      >
                        <XCircle className="size-3 text-rose-500" aria-hidden="true" />
                        <span>Flag Blocker</span>
                      </Button>
                    </div>
                  </CardContent>
                </Card>

                {/* Quick-Control Panel: Agent Say + It.state JSON Patch */}
                <div className="grid content-start gap-4">
                  <Card size="sm">
                    <CardHeader className="pb-2">
                      <CardTitle id={`${baseId}-say-heading`} className="flex items-center gap-1.5 text-sm">
                        <Sparkles className="size-3.5" aria-hidden="true" />
                        <span>Agent Say</span>
                      </CardTitle>
                      <CardDescription className="text-xs">
                        Display a status banner above the live page stage.
                      </CardDescription>
                    </CardHeader>
                    <CardContent>
                      <form
                        aria-labelledby={`${baseId}-say-heading`}
                        onSubmit={handleSaySubmit}
                        noValidate
                        className="grid gap-2.5"
                      >
                        <div className="grid gap-1">
                          <Label htmlFor={`${baseId}-say-input`} className="text-xs">
                            Banner message
                          </Label>
                          <Input
                            ref={sayInputRef}
                            id={`${baseId}-say-input`}
                            name="say"
                            value={sayText}
                            onChange={(e) => {
                              setSayText(e.target.value);
                              if (sayError) setSayError("");
                            }}
                            placeholder="Review PR checks before approving..."
                            required
                            aria-invalid={sayError ? "true" : undefined}
                            aria-describedby={sayError ? `${baseId}-say-err` : undefined}
                          />
                          {sayError && (
                            <p id={`${baseId}-say-err`} className="text-destructive text-xs">
                              {sayError}
                            </p>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center justify-end gap-2">
                          {selectedPage.say && (
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              disabled={sendingSay}
                              onClick={() => void handleClearSay()}
                            >
                              Clear
                            </Button>
                          )}
                          <Button type="submit" size="sm" disabled={sendingSay}>
                            <Send className="size-3.5" aria-hidden="true" />
                            <span>{sendingSay ? "Posting..." : "Update Say"}</span>
                          </Button>
                        </div>
                      </form>
                    </CardContent>
                  </Card>

                  <Card size="sm">
                    <CardHeader className="pb-2">
                      <div className="flex items-center justify-between gap-2">
                        <CardTitle id={`${baseId}-state-heading`} className="text-sm">
                          Live State (<code>It.state</code>)
                        </CardTitle>
                        <Badge variant="outline" className="font-mono text-[11px]">
                          rev {selectedPage.revision ?? 0}
                        </Badge>
                      </div>
                      <CardDescription className="text-xs">
                        Patch JSON state and sync to standalone live pages.
                      </CardDescription>
                    </CardHeader>
                    <CardContent>
                      <form
                        aria-labelledby={`${baseId}-state-heading`}
                        onSubmit={handleStatePatchSubmit}
                        noValidate
                        className="grid gap-2.5"
                      >
                        <div className="grid gap-1">
                          <Label htmlFor={`${baseId}-state-json`} className="text-xs">
                            State Patch (JSON object)
                          </Label>
                          <Textarea
                            ref={stateTextareaRef}
                            id={`${baseId}-state-json`}
                            name="statePatch"
                            value={stateJson}
                            onChange={(e) => {
                              setStateJson(e.target.value);
                              if (stateError) setStateError("");
                            }}
                            rows={7}
                            className="min-h-36 font-mono text-xs"
                            aria-invalid={stateError ? "true" : undefined}
                            aria-describedby={stateError ? `${baseId}-state-err` : undefined}
                          />
                          {stateError && (
                            <p id={`${baseId}-state-err`} className="text-destructive text-xs">
                              {stateError}
                            </p>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setStateJson(JSON.stringify(selectedPage.state ?? {}, null, 2));
                              setStateError("");
                            }}
                          >
                            Reset to Current
                          </Button>
                          <Button type="submit" size="sm" disabled={patchingState}>
                            <Check className="size-3.5" aria-hidden="true" />
                            <span>{patchingState ? "Patching..." : "Patch State"}</span>
                          </Button>
                        </div>
                      </form>
                    </CardContent>
                  </Card>
                </div>
              </div>

              {/* Pending Actions Strip */}
              <section aria-labelledby={`${baseId}-pending-actions-heading`} className="grid gap-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 id={`${baseId}-pending-actions-heading`} className="text-base font-semibold">
                      Pending Actions ({pendingActionsForActivePage.length})
                    </h2>
                    <p className="text-muted-foreground text-xs">
                      Actions emitted from the live stage via <code>It.action</code> await acknowledgement or routing to chat.
                    </p>
                  </div>
                  {totalPendingCount > pendingActionsForActivePage.length && (
                    <Button type="button" size="xs" variant="outline" onClick={() => setActiveTab("displays")}>
                      View all {totalPendingCount} pending actions
                    </Button>
                  )}
                </div>

                {pendingActionsForActivePage.length === 0 ? (
                  <EmptyState
                    icon={MessageSquare}
                    title="No pending actions on this page"
                    description="Click an interactive control inside the Live Stage to emit an it:action event."
                  />
                ) : (
                  <div className="grid gap-3">
                    {pendingActionsForActivePage.map((a) => (
                      <ActionItemCard
                        key={a.id}
                        action={a}
                        pageTitle={pageTitleMap.get(a.pageId) ?? a.pageTitle ?? selectedPage.title}
                        busy={busyActionId === a.id}
                        onSendToChat={handleSendActionToChat}
                        onAck={(act) => void handleAckAction(act, false)}
                        onFail={(act) => void handleAckAction(act, true)}
                      />
                    ))}
                  </div>
                )}
              </section>
            </div>
          )}
        </TabsContent>

        {/* Tab 2: Page Source */}
        <TabsContent value="source">
          {!selectedPage ? (
            <EmptyState
              icon={Code2}
              title="No page selected"
              description="Select or create a Live Page first to edit its HTML source."
            />
          ) : (
            <Card>
              <CardHeader>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <CardTitle id={`${baseId}-source-heading`} className="text-base">
                      Page Source — {selectedPage.title}
                    </CardTitle>
                    <CardDescription>
                      Edit the title and standalone HTML document. Saving updates the backend and re-renders the sandboxed stage immediately.
                    </CardDescription>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    disabled={deletingPage || savingSource}
                    onClick={() => void handleDeletePage()}
                  >
                    <Trash2 className="size-3.5" aria-hidden="true" />
                    <span>{deletingPage ? "Deleting..." : "Delete Page"}</span>
                  </Button>
                </div>
              </CardHeader>
              <CardContent>
                <form
                  aria-labelledby={`${baseId}-source-heading`}
                  onSubmit={handleSaveSource}
                  noValidate
                  className="grid gap-4"
                >
                  <div className="grid gap-1.5">
                    <Label htmlFor={`${baseId}-source-title`}>
                      Page Title <span aria-hidden="true">*</span>
                    </Label>
                    <Input
                      ref={sourceTitleRef}
                      id={`${baseId}-source-title`}
                      name="pageTitle"
                      value={editTitle}
                      onChange={(e) => {
                        setEditTitle(e.target.value);
                        if (sourceTitleError) setSourceTitleError("");
                      }}
                      placeholder="Enter page title"
                      required
                      aria-invalid={sourceTitleError ? "true" : undefined}
                      aria-describedby={sourceTitleError ? `${baseId}-source-title-err` : undefined}
                    />
                    {sourceTitleError && (
                      <p id={`${baseId}-source-title-err`} className="text-destructive text-xs">
                        {sourceTitleError}
                      </p>
                    )}
                  </div>

                  <div className="grid gap-1.5">
                    <Label htmlFor={`${baseId}-source-html`}>HTML Source</Label>
                    <Textarea
                      id={`${baseId}-source-html`}
                      name="pageHtml"
                      value={editHtml}
                      onChange={(e) => setEditHtml(e.target.value)}
                      rows={18}
                      spellCheck={false}
                      className="min-h-96 font-mono text-xs"
                    />
                  </div>

                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={savingSource}
                      onClick={() => {
                        setEditTitle(selectedPage.title);
                        setEditHtml(selectedPage.html);
                        setSourceTitleError("");
                      }}
                    >
                      Revert Changes
                    </Button>
                    <Button type="submit" size="sm" disabled={savingSource || deletingPage}>
                      <Play className="size-3.5" aria-hidden="true" />
                      <span>{savingSource ? "Saving..." : "Save & Re-render"}</span>
                    </Button>
                  </div>
                </form>
              </CardContent>
            </Card>
          )}
        </TabsContent>

        {/* Tab 3: Displays & Actions */}
        <TabsContent value="displays">
          <div className="grid min-w-0 gap-6">
            {/* Paired Displays Panel */}
            <section aria-labelledby={`${baseId}-displays-heading`} className="grid gap-4">
              <div>
                <h2 id={`${baseId}-displays-heading`} className="text-base font-semibold">
                  Paired Displays ({displays.length})
                </h2>
                <p className="text-muted-foreground text-xs">
                  Pair external screens or kiosk windows, control whether AI agents can push updates, and lock displays to a specific Live Page.
                </p>
              </div>

              <Card size="sm">
                <CardHeader className="pb-2">
                  <CardTitle id={`${baseId}-pair-heading`} className="text-sm">
                    Pair a New Display
                  </CardTitle>
                </CardHeader>
                <CardContent className="grid gap-3">
                  <form
                    aria-labelledby={`${baseId}-pair-heading`}
                    onSubmit={handlePairDisplay}
                    noValidate
                    className="flex flex-wrap items-end gap-3"
                  >
                    <div className="grid min-w-52 flex-1 gap-1.5">
                      <Label htmlFor={`${baseId}-pair-name`} className="text-xs">
                        Display Name <span aria-hidden="true">*</span>
                      </Label>
                      <Input
                        ref={pairNameRef}
                        id={`${baseId}-pair-name`}
                        name="displayName"
                        value={pairName}
                        onChange={(e) => {
                          setPairName(e.target.value);
                          if (pairNameError) setPairNameError("");
                        }}
                        placeholder="Studio Display"
                        required
                        aria-invalid={pairNameError ? "true" : undefined}
                        aria-describedby={pairNameError ? `${baseId}-pair-err` : undefined}
                      />
                    </div>

                    <div className="flex h-9 items-center gap-2 rounded-xl border px-3">
                      <Switch
                        id={`${baseId}-pair-agents`}
                        checked={pairAgentsAllowed}
                        onCheckedChange={setPairAgentsAllowed}
                      />
                      <Label htmlFor={`${baseId}-pair-agents`} className="text-xs">
                        Agents Allowed
                      </Label>
                    </div>

                    <Button type="submit" size="sm" disabled={pairingDisplay}>
                      <Plus className="size-3.5" aria-hidden="true" />
                      <span>{pairingDisplay ? "Pairing..." : "Pair Display"}</span>
                    </Button>
                  </form>
                  {pairNameError && (
                    <p id={`${baseId}-pair-err`} className="text-destructive text-xs">
                      {pairNameError}
                    </p>
                  )}

                  {latestPairInfo && (latestPairInfo.pairCode || latestPairInfo.url) && (
                    <div
                      role="status"
                      className="bg-muted/40 flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs"
                    >
                      <div className="grid gap-0.5">
                        <span className="font-medium">
                          Paired {displayLabel(latestPairInfo)} ({latestPairInfo.id})
                        </span>
                        {latestPairInfo.pairCode && (
                          <span className="text-muted-foreground font-mono">
                            Code: {latestPairInfo.pairCode}
                          </span>
                        )}
                        {latestPairInfo.url && (
                          <span className="text-muted-foreground font-mono break-all">
                            URL: {latestPairInfo.url}
                          </span>
                        )}
                      </div>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() =>
                          void handleCopyText(
                            latestPairInfo.url || latestPairInfo.pairCode || latestPairInfo.id,
                            "pairing details",
                          )
                        }
                      >
                        <Copy className="size-3" aria-hidden="true" />
                        <span>Copy</span>
                      </Button>
                    </div>
                  )}
                </CardContent>
              </Card>

              {displays.length === 0 ? (
                <EmptyState
                  icon={Monitor}
                  title="No displays paired"
                  description="Pair a display above to push Live Pages onto secondary screens or browser views."
                />
              ) : (
                <div className="grid gap-3 md:grid-cols-2">
                  {displays.map((d) => {
                    const busy = busyDisplayId === d.id;
                    const activeTargetId = d.lockedPageId || d.activePageId;
                    const activeTargetTitle = activeTargetId
                      ? pageTitleMap.get(activeTargetId) ?? activeTargetId
                      : null;
                    const isLocked = Boolean(d.lockedPageId);
                    const isLockedToSelected = Boolean(selectedPage && d.lockedPageId === selectedPage.id);
                    const switchId = `${baseId}-display-agents-${d.id}`;

                    return (
                      <Card key={d.id} size="sm">
                        <CardContent className="grid gap-3">
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="truncate text-sm font-semibold">{displayLabel(d)}</span>
                                <Badge variant="outline" className="text-[11px]">
                                  paired
                                </Badge>
                                {isLocked && (
                                  <Badge variant="secondary" className="gap-1 text-[11px]">
                                    <Lock className="size-3" aria-hidden="true" />
                                    <span>Locked</span>
                                  </Badge>
                                )}
                              </div>
                              <div className="text-muted-foreground mt-0.5 flex flex-wrap items-center gap-2 text-xs">
                                <span className="font-mono">{d.id}</span>
                                {(d.lastPushedAt || d.pairedAt || d.updatedAt) && (
                                  <span>{safeAgo(d.lastPushedAt || d.pairedAt || d.updatedAt)}</span>
                                )}
                              </div>
                            </div>

                            <Button
                              type="button"
                              size="icon-xs"
                              variant="ghost"
                              disabled={busy}
                              aria-label={`Delete display ${displayLabel(d)}`}
                              onClick={() => void handleDeleteDisplay(d)}
                              className="text-destructive"
                            >
                              <Trash2 className="size-3.5" aria-hidden="true" />
                            </Button>
                          </div>

                          {activeTargetTitle && (
                            <div className="bg-muted/40 rounded-lg border px-2.5 py-1.5 text-xs">
                              <span className="text-muted-foreground">
                                {isLocked ? "Locked page: " : "Active page: "}
                              </span>
                              <span className="font-medium">{activeTargetTitle}</span>
                            </div>
                          )}

                          <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-2.5">
                            <div className="flex items-center gap-2">
                              <Switch
                                id={switchId}
                                checked={Boolean(d.agentsAllowed)}
                                disabled={busy}
                                onCheckedChange={(checked) =>
                                  void handlePatchDisplay(d, { agentsAllowed: checked })
                                }
                              />
                              <Label htmlFor={switchId} className="text-xs">
                                Agents Allowed
                              </Label>
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5">
                              {isLocked && (
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="outline"
                                  disabled={busy}
                                  aria-label={`Unlock ${displayLabel(d)}`}
                                  onClick={() => void handlePatchDisplay(d, { lockedPageId: null })}
                                >
                                  <Unlock className="size-3" aria-hidden="true" />
                                  <span>Unlock</span>
                                </Button>
                              )}
                              {(!isLocked || !isLockedToSelected) && selectedPage && (
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="secondary"
                                  disabled={busy}
                                  aria-label={`Lock ${displayLabel(d)} to ${selectedPage.title}`}
                                  onClick={() =>
                                    void handlePatchDisplay(d, { lockedPageId: selectedPage.id })
                                  }
                                >
                                  <Lock className="size-3" aria-hidden="true" />
                                  <span>Lock to Active</span>
                                </Button>
                              )}
                            </div>
                          </div>
                        </CardContent>
                      </Card>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Full Actions Log */}
            <section aria-labelledby={`${baseId}-actions-log-heading`} className="grid gap-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 id={`${baseId}-actions-log-heading`} className="text-base font-semibold">
                    Full Actions Log ({filteredActionsLog.length})
                  </h2>
                  <p className="text-muted-foreground text-xs">
                    Filter pending, acknowledged, and failed actions across all Live Pages.
                  </p>
                </div>

                <div role="group" aria-label="Filter actions by status" className="flex flex-wrap items-center gap-1">
                  {(
                    [
                      ["all", "All"],
                      ["pending", "Pending"],
                      ["acked", "Acked"],
                      ["failed", "Failed"],
                    ] as const
                  ).map(([val, label]) => (
                    <Button
                      key={val}
                      type="button"
                      size="sm"
                      variant={actionStatusFilter === val ? "default" : "outline"}
                      aria-pressed={actionStatusFilter === val}
                      onClick={() => setActionStatusFilter(val)}
                    >
                      {label}
                    </Button>
                  ))}
                </div>
              </div>

              <search className="grid gap-3 sm:grid-cols-2">
                <div className="grid gap-1">
                  <Label htmlFor={`${baseId}-action-search`} className="text-xs">
                    Search actions
                  </Label>
                  <Input
                    id={`${baseId}-action-search`}
                    type="search"
                    value={actionQuery}
                    onChange={(e) => setActionQuery(e.target.value)}
                    placeholder="Filter by action name, id, or JSON payload..."
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                  />
                </div>
                <div className="grid gap-1">
                  <Label htmlFor={`${baseId}-action-page-filter`} className="text-xs">
                    Filter by page
                  </Label>
                  <Select value={actionPageFilter} onValueChange={setActionPageFilter}>
                    <SelectTrigger id={`${baseId}-action-page-filter`} className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={ALL_PAGES_FILTER}>All pages</SelectItem>
                      {pages.map((p) => (
                        <SelectItem key={p.id} value={p.id}>
                          {p.title}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </search>

              {filteredActionsLog.length === 0 ? (
                <EmptyState
                  icon={MessageSquare}
                  title="No actions match the current filters"
                  description="Events emitted via It.action or it:fault across your Live Pages appear here."
                />
              ) : (
                <div className="grid gap-3">
                  {filteredActionsLog.map((a) => (
                    <ActionItemCard
                      key={a.id}
                      action={a}
                      pageTitle={pageTitleMap.get(a.pageId) ?? a.pageTitle ?? a.pageId ?? "LivePage"}
                      busy={busyActionId === a.id}
                      onSendToChat={handleSendActionToChat}
                      onAck={(act) => void handleAckAction(act, false)}
                      onFail={(act) => void handleAckAction(act, true)}
                    />
                  ))}
                </div>
              )}
            </section>
          </div>
        </TabsContent>
      </Tabs>
    </Page>
  );
}
