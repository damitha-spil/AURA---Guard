import * as React from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import {
  ArrowUp,
  BookOpen,
  Bot,
  Check,
  ChevronDown,
  Copy,
  Eye,
  FlaskConical,
  GitPullRequest,
  Globe,
  PanelRight,
  Paperclip,
  Play,
  Plus,
  RotateCcw,
  Search,
  Shield,
  Square,
  TrendingUp,
  X,
} from "lucide-react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { AssistantAvatar, BrandAvatar } from "@/components/app/brand";
import { FullQaCard } from "@/components/app/full-qa-card";
import { applyFullQaEvent, emptyView, viewFromResult } from "@/lib/full-qa";
import type { FqResult, FqView } from "@/lib/full-qa";

const ReoBot3D = React.lazy(() => import("@/components/app/reo-bot-3d"));
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ChatList, chatTitle, type ChatSummary } from "@/components/app/chat-list";
import { ExecutionChain } from "@/components/app/execution-chain";
import { FindBar, Marked } from "@/components/app/chat-find";
import { SafeText } from "@/components/app/safe-text";
import { SavedPrompts } from "@/components/app/saved-prompts";
import { ErrorBoundary } from "@/components/app/error-boundary";
import { HISTORY_NOTE, MAX_FILES_PER_MESSAGE, MAX_MESSAGE_CHARS, MAX_UPLOAD_BYTES, chatMarkdown, formatBytes, legacyAttachments, recallable } from "@/lib/chat";
import type { AttachmentInfo } from "@/lib/chat";
import { AttachmentViewer, FileCard } from "@/components/app/attachments";
import type { CardFile } from "@/components/app/attachments";
import { ApprovalCardView, CreatedLinks, MissionCard } from "@/components/app/chat-extras";
import { upsertById } from "@/lib/missions";
import type { ApprovalInfo, CreatedInfo, MissionInfo } from "@/lib/missions";
import { useShortcut } from "@/lib/keybindings";
import { notifyReply } from "@/lib/notify";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { ChatModelPicker } from "@/components/app/chat-model-picker";
import { AgentSwarm, type SwarmState } from "@/components/app/agent-swarm";
import { isSwarmMission } from "@/lib/chat-route";
import { cn } from "@/lib/utils";
import { useAppearance } from "@/lib/appearance";
import { ClarifyChoices, RepeatSuggestion, SkillPicker, SlowNotice, TodoPanel } from "@/components/app/composer-extras";
import type { Activity, Clarify, PickedSkill, Todo } from "@/components/app/composer-extras";
import { OnboardingChecklist } from "@/components/app/onboarding";
import { AnswerDocument } from "@/components/app/export-buttons";
import { meter } from "@/lib/context-meter";
import { kindOfName, triage } from "@/lib/preview";
import { friendlyStep } from "@/lib/step-labels";
import { BASIC_COMMANDS, SLASH_MENU, isRunnerCommand, slashName } from "@/lib/slash";
import { apiDelete, apiGet, apiPatch, apiPost, apiPut, apiUpload, streamNdjson } from "@/lib/api";
import { ActionCard } from "@/components/app/action-card";
import { asCard } from "@/lib/chat-card";
import type { ChatCard } from "@/lib/chat-card";
import { CANCELLED, confirmedStream } from "@/lib/confirmed-post";

interface WorkStep {
  /** Engine step id: the same id again updates the same row. */
  id?: string;
  label: string;
  status: string;
}

/** A stored trace shown as the "Worked for" list. */
function workFromTrace(trace?: { id?: string; label: string; status: string; ms?: number }[]): { secs: number; steps: WorkStep[] } | undefined {
  if (!trace?.length) return undefined;
  const ms = trace.reduce((n, t) => n + (t.ms ?? 0), 0);
  return { secs: Math.max(1, Math.round(ms / 1000)), steps: trace.map((t) => ({ ...(t.id ? { id: t.id } : {}), label: t.label, status: t.status })) };
}

interface ChatMsg {
  role: "user" | "assistant";
  text: string;
  ts?: string;
  error?: boolean;
  pending?: boolean;
  sources?: { ref: string; title?: string; kind?: string; status?: string }[];
  trace?: { id?: string; label: string; status: string; ms?: number }[];
  /** Files sent with this (user) message. */
  attachments?: AttachmentInfo[];
  work?: { secs: number; steps: WorkStep[] };
  swarm?: SwarmState;
  /** True while answer text is arriving token by token; the text is shown as it grows. */
  streaming?: boolean;
  /** Approve / Decline cards the agent raised while writing this reply. */
  approvals?: ApprovalInfo[];
  /** Items REO created in its own data for this reply. */
  created?: CreatedInfo[];
  /** A clarifying question with clickable choices (stored, so it survives a reload). */
  needsInput?: Clarify;
  /** Full QA card: live state, or the stored result of a finished run (after a reload). */
  fullQa?: FqView | FqResult;
  /** What REO did or offers to do from this message: a run, a command, a list, a file, a chart. */
  card?: ChatCard;
  /** Marks the reply of a run started in this window, so updates reach only that bubble. */
  run?: number;
}

interface MissionStep {
  id: string;
  agent: string;
  title: string;
  status: string;
}

interface ToolLog {
  agent: string;
  tool: string;
  status: string;
  detail: string;
  output?: unknown;
}

interface BrainSummary {
  wanted?: string;
  wantedSource?: string;
  picked: string | null;
  backends: { id: string; label: string; available: boolean }[];
  models: {
    current: Record<string, string>;
    catalogue: { id: string; label: string; note?: string; backends: string[] }[];
  };
}

interface AgentLite {
  id: string;
  name: string;
  role: string;
}

/** A file chosen in the composer. It is uploaded when the message is sent. */
interface AttachedFile extends CardFile {
  key: string;
  file?: File;
}

const PRESETS = [
  { icon: FlaskConical, title: "Inspect the UI", desc: "QA crawl of UI features and desktop windows", prompt: "@qa inspect UI features and desktop crawlers" },
  { icon: Shield, title: "Security audit", desc: "Probe localhost backend safety", prompt: "@security audit localhost backend safety" },
  { icon: GitPullRequest, title: "Review latest commit", desc: "Analyze the most recent changes", prompt: "@review analyze latest commit changes" },
  { icon: TrendingUp, title: "Trajectory and drift", desc: "7-day commits and knowledge drift", prompt: "@qe compute 7-day commit trajectory & KB drift" },
];


/** A failed request arrives as the raw reply body; show only its error sentence. */
function errorText(message: unknown): string {
  const raw = String(message || "Error running request.");
  try {
    const parsed = JSON.parse(raw) as { error?: unknown };
    return typeof parsed.error === "string" ? parsed.error : raw;
  } catch {
    return raw;
  }
}

function statusVariant(s: string) {
  return s === "error" ? ("destructive" as const) : s === "done" ? ("default" as const) : ("secondary" as const);
}

function useIsXl() {
  const [xl, setXl] = React.useState(() => window.matchMedia("(min-width: 1280px)").matches);
  React.useEffect(() => {
    const mq = window.matchMedia("(min-width: 1280px)");
    const on = () => setXl(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return xl;
}

export function WorkspaceView({
  initialPrompt,
  routeNotice,
  resetKey,
  active,
  headSlot,
  listSlot,
  onClearInitial,
  onOpenDefects,
  onOpenView,
  openRequest,
  onOpenSettings,
}: {
  initialPrompt?: string;
  routeNotice?: string;
  resetKey: number;
  active: boolean;
  headSlot: HTMLElement | null;
  listSlot: HTMLElement | null;
  onClearInitial: () => void;
  onOpenDefects: () => void;
  /** Opens another page (the list a created item lives in). */
  onOpenView?: (view: string) => void;
  /** A chat picked outside this page (command palette). `n` changes on each pick. */
  openRequest?: { id: string; n: number };
  onOpenSettings: (tab: string) => void;
}) {
  const [chats, setChats] = React.useState<ChatSummary[]>([]);
  const [chatsLoaded, setChatsLoaded] = React.useState(false);
  const [activeId, setActiveId] = React.useState<string | null>(null);
  // Read by running requests, which outlive the render that started them.
  const activeRef = React.useRef<string | null>(null);
  const openSeq = React.useRef(0);
  const runSeq = React.useRef(0);
  const [findOpen, setFindOpen] = React.useState(false);
  const [findQuery, setFindQuery] = React.useState("");
  const [findFocus, setFindFocus] = React.useState(0);
  const messagesBox = React.useRef<HTMLDivElement | null>(null);
  const recall = React.useRef<{ index: number; draft: string } | null>(null);
  const [messages, setMessages] = React.useState<ChatMsg[]>([]);
  const [input, setInput] = React.useState("");
  const [notesOnly, setNotesOnly] = React.useState(false);
  const appearance = useAppearance();
  const [showWork, setShowWork] = React.useState(appearance.showWork);
  React.useEffect(() => setShowWork(appearance.showWork), [appearance.showWork]);
  const [webSearch, setWebSearch] = React.useState(false);
  // Agent mode: the model may ask REO to run read-only tools. On by default.
  const [agentOn, setAgentOn] = React.useState(true);
  const [runnerNames, setRunnerNames] = React.useState<string[]>(BASIC_COMMANDS);
  const inputRef = React.useRef<HTMLTextAreaElement | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [activeMissionId, setActiveMissionId] = React.useState<string | null>(null);
  const [harnessOpen, setHarnessOpen] = React.useState(false);
  const [missionSub, setMissionSub] = React.useState("Ready for multi-agent execution");
  const [planSteps, setPlanSteps] = React.useState<MissionStep[]>([]);
  const [toolLogs, setToolLogs] = React.useState<ToolLog[]>([]);
  const [autoDefects, setAutoDefects] = React.useState<{ id: string; title: string }[]>([]);
  const [docSheet, setDocSheet] = React.useState<{ title: string; content: string } | null>(null);
  const [brain, setBrain] = React.useState<BrainSummary | null>(null);
  const [agents, setAgents] = React.useState<AgentLite[]>([]);
  const [deleteTarget, setDeleteTarget] = React.useState<ChatSummary | null>(null);
  const [presetGaze, setPresetGaze] = React.useState(0);
  const [attachments, setAttachments] = React.useState<AttachedFile[]>([]);
  const [uploading, setUploading] = React.useState(false);
  const [viewer, setViewer] = React.useState<CardFile | null>(null);
  const [dragOver, setDragOver] = React.useState(false);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const [justReplied, setJustReplied] = React.useState(false);
  const prevBusyRef = React.useRef(false);
  React.useEffect(() => {
    if (prevBusyRef.current && !busy && messages.length > 0) {
      setJustReplied(true);
      const t = window.setTimeout(() => setJustReplied(false), 1800);
      prevBusyRef.current = busy;
      return () => window.clearTimeout(t);
    }
    prevBusyRef.current = busy;
  }, [busy, messages.length]);
  const abortRef = React.useRef<AbortController | null>(null);
  // Background missions of the open chat. Polled; the engine keeps them going while this page is closed.
  const [missionList, setMissionList] = React.useState<MissionInfo[]>([]);
  const [missionTick, setMissionTick] = React.useState(0);
  const seenRunning = React.useRef(new Set<string>());
  const busyRef = React.useRef(false);
  busyRef.current = busy;
  const endRef = React.useRef<HTMLDivElement | null>(null);
  // One skill at a time, for the chat on screen only.
  const [skill, setSkill] = React.useState<PickedSkill | null>(null);
  const [todos, setTodos] = React.useState<Todo[]>([]);
  const [memoryChars, setMemoryChars] = React.useState(0);
  const activity = React.useRef<Activity>({ at: 0, step: "" });
  React.useEffect(() => {
    if (!active || busy) return;
    let stop = false;
    void apiGet<{ entries?: { text: string }[] }>("/api/memory").then((r) => {
      if (!stop && r.ok) setMemoryChars((r.data.entries ?? []).reduce((n, e) => n + e.text.length + 3, 0));
    });
    return () => { stop = true; };
  }, [active, busy]);
  const loadTodos = React.useCallback(async (id: string) => {
    const r = await apiGet<{ items?: Todo[] }>(`/api/chats/${id}/todos`);
    if (r.ok && activeRef.current === id) setTodos(r.data.items ?? []);
  }, []);
  React.useEffect(() => {
    if (activeId && !busy) void loadTodos(activeId);
  }, [activeId, busy, loadTodos]);
  async function saveTodos(items: Todo[]) {
    const id = activeRef.current;
    if (!id) return;
    const r = await apiPut<{ items: Todo[] }>(`/api/chats/${id}/todos`, { items });
    if (!r.ok) return void toast.error(r.error || "Could not change the list.");
    if (activeRef.current === id) setTodos(r.data.items ?? []);
  }
  const isXl = useIsXl();

  const refreshBrain = React.useCallback(async () => {
    const r = await apiGet<BrainSummary>("/api/brain");
    if (r.ok) setBrain(r.data);
  }, []);

  async function switchModel(backendId: string, modelId: string) {
    const chosenLabel = brain?.models.catalogue.find((m) => m.id === modelId)?.label || modelId;
    setBrain((prev) =>
      prev
        ? {
            ...prev,
            picked: backendId,
            wanted: backendId,
            models: { ...prev.models, current: { ...prev.models.current, [backendId]: modelId } },
          }
        : prev,
    );
    const payload =
      brain?.wantedSource === "env"
        ? { models: { [backendId]: modelId } }
        : { backend: backendId, models: { [backendId]: modelId } };
    const r = await apiPut<BrainSummary>("/api/brain", payload);
    if (r.ok) {
      setBrain(r.data);
      toast.success(`Switched to ${chosenLabel}`);
    } else {
      refreshBrain();
      toast.error(r.error || "Could not switch model");
    }
  }

  async function refreshChats() {
    const r = await apiGet<{ chats: ChatSummary[] }>("/api/chats");
    if (r.ok) setChats(r.data.chats || []);
    setChatsLoaded(true);
  }

  // Unsent text and files stay with their chat. Kept in memory only: unsent text is not masked yet,
  // so it is never written to disk.
  const drafts = React.useRef(new Map<string, { input: string; attachments: AttachedFile[] }>());
  const draftNow = React.useRef({ input, attachments });
  draftNow.current = { input, attachments };

  const showChat = React.useCallback((id: string | null, next: ChatMsg[]) => {
    if (id !== activeRef.current) {
      drafts.current.set(activeRef.current ?? "new", draftNow.current);
      const draft = drafts.current.get(id ?? "new") ?? { input: "", attachments: [] };
      // Now held by the box itself; a copy left here could bring back text that was already sent.
      drafts.current.delete(id ?? "new");
      draftNow.current = draft;
      setInput(draft.input);
      setAttachments(draft.attachments);
      setFindOpen(false);
      setFindQuery("");
      recall.current = null;
      setSkill(null);
      setTodos([]);
    }
    activeRef.current = id;
    setActiveId(id);
    setMessages(next);
  }, []);

  async function openChat(id: string, find?: string) {
    const seq = ++openSeq.current;
    const r = await apiGet<{ id: string; messages: ChatMsg[] }>(`/api/chats/${id}`);
    if (seq !== openSeq.current) return;
    if (!r.ok) return void toast.error(r.error || "Could not open the chat.");
    showChat(id, (r.data.messages || []).map((m) => (m.role === "assistant" && m.trace && !m.work ? { ...m, work: workFromTrace(m.trace) } : m)));
    if (find) {
      setFindQuery(find);
      setFindOpen(true);
      setFindFocus((n) => n + 1);
    }
  }

  const newChat = React.useCallback(() => {
    openSeq.current++;
    showChat(null, []);
  }, [showChat]);

  async function deleteChat(id: string) {
    const r = await apiDelete(`/api/chats/${id}`);
    if (r.ok) {
      if (activeRef.current === id) newChat();
      drafts.current.delete(id);
    }
    toast(r.ok ? "Chat deleted" : "Could not delete chat");
    refreshChats();
  }

  async function updateChat(id: string, patch: { title?: string; pinned?: boolean }) {
    const r = await apiPatch(`/api/chats/${id}`, patch);
    if (!r.ok) toast.error(r.error || "Could not change the chat.");
    refreshChats();
  }

  async function copyChat(c: ChatSummary) {
    const r = await apiGet<{ messages: ChatMsg[] }>(`/api/chats/${c.id}`);
    if (!r.ok) return void toast.error(r.error || "Could not read the chat.");
    copy(chatMarkdown(chatTitle(c.title), r.data.messages || []));
  }

  async function openSource(ref: string, title?: string) {
    const r = await apiGet<{ content?: string; text?: string; title?: string }>(
      `/api/doc?ref=${encodeURIComponent(ref)}`,
    );
    setDocSheet({
      title: r.data?.title || title || ref,
      content: r.data?.content || r.data?.text || r.error || "Document unavailable.",
    });
  }

  async function decideApproval(id: string, approve: boolean) {
    const r = await apiPost(`/api/approvals/${id}`, { approve });
    if (!r.ok) toast.error(r.error || "That card is not waiting any more.");
    setMissionTick((n) => n + 1);
  }

  async function cancelMission(id: string) {
    const r = await apiPost(`/api/missions/${id}/cancel`, {});
    if (!r.ok) toast.error(r.error || "Could not cancel the mission.");
    setMissionTick((n) => n + 1);
  }

  React.useEffect(() => {
    seenRunning.current = new Set();
    if (!activeId) { setMissionList([]); return; }
    let stop = false;
    let timer: number | undefined;
    const tick = async () => {
      const r = await apiGet<{ missions: MissionInfo[] }>(`/api/missions?chat=${activeId}`);
      if (stop) return;
      const running = (r.ok ? r.data.missions || [] : []).filter((m) => m.status === "running");
      setMissionList(running);
      // A mission has no stream, so its to-do list is read again while it runs.
      if (running.length) void loadTodos(activeId);
      const now = new Set(running.map((m) => m.id));
      const ended = [...seenRunning.current].some((id) => !now.has(id));
      seenRunning.current = now;
      // A mission that ended has saved its answer in the chat: load it.
      if (ended && !busyRef.current) { void openChat(activeId); void refreshChats(); }
      timer = window.setTimeout(tick, now.size ? 1500 : 5000);
    };
    void tick();
    return () => { stop = true; window.clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId, missionTick]);

  const runPrompt = React.useCallback(
    async (text: string, files?: AttachmentInfo[], opts?: { mission?: boolean; choice?: "agent" | "qa" }) => {
      const q = text.trim();
      const withFiles = !!files?.length;
      if ((!q && !withFiles) || busy) return;
      recall.current = null;

      // A clicked choice is only ever a chat message: its words may come from a model, so they never start a command, a swarm or a creation.
      const choice = opts?.choice;

      // 1. Live swarm steering while an active swarm mission is already running
      if (activeMissionId && !withFiles && !choice) {
        const isSteer = /^(stop|cancel|abort|skip\s+[a-z0-9_-]+)\b/i.test(q) || /@[a-z0-9-]+/i.test(q);
        if (isSteer) {
          setMessages((prev) => [...prev, { role: "user", text: q }]);
          const r = await apiPost<{ ok?: boolean; action?: string; target?: string }>(
            `/api/reo/mission/${activeMissionId}/message`,
            { text: q },
          );
          if (r.ok) {
            toast.success(`Swarm command: ${r.data.action || "sent"}`);
          } else {
            toast.error(r.error || "Could not steer running swarm");
          }
          return;
        }
        // Regular chat message while swarm runs: pass as a note to swarm AND ask REO chat concurrently
        apiPost(`/api/reo/mission/${activeMissionId}/message`, { text: q }).catch(() => {});
      }

      // 2. Natural-language asset creation: "create an agent / tool / skill ..."
      const createMatch = withFiles || choice ? null : /^(?:create|make|build)\s+(?:an?\s+)?(agent|tool|skill)\s+([\s\S]+)$/i.exec(q);
      if (createMatch) {
        const kind = createMatch[1]!.toLowerCase() as "agent" | "tool" | "skill";
        const description = createMatch[2]!.trim();
        setBusy(true);
        setMessages((prev) => [...prev, { role: "user", text: q }, { role: "assistant", text: "Creating with REO...", pending: true }]);
        const res = await apiPost<{ ok: boolean; item?: { id?: string; name: string } }>("/api/reo/create", { kind, description });
        setBusy(false);
        const msg = res.ok
          ? `Created ${kind}: **${res.data.item?.name || ""}** (${res.data.item?.id || "ready"}) — tagged **Created by REO** in the Agents view.`
          : `Could not create ${kind}: ${res.error || "failed"}`;
        setMessages((prev) => [...prev.slice(0, -1), { role: "assistant", text: msg, error: !res.ok }]);
        apiGet<{ agents: AgentLite[] }>("/api/reo/agents").then((r) => {
          if (r.ok) setAgents(r.data.agents || []);
        });
        return;
      }

      // 3. Multi-agent Swarm Mission (runs non-blocking so user can chat while swarm runs!)
      const name = slashName(q);
      const runner = !withFiles && !choice && isRunnerCommand(q, runnerNames);
      const isMission = !choice && isSwarmMission(q, { withFiles, slash: name, runner });

      if (isMission) {
        const missionId = `mission-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
        setActiveMissionId(missionId);
        setPlanSteps([]);
        setToolLogs([]);
        setAutoDefects([]);
        setMissionSub("Launching parallel REO agent swarm...");

        const initSwarm: SwarmState = {
          id: missionId,
          status: "running",
          startedAt: Date.now(),
          agents: [],
          tools: [],
          chat: [],
          defects: [],
          learned: [],
        };
        setMessages((prev) => [...prev, { role: "user", text: q }, { role: "assistant", text: "", swarm: initSwarm }]);

        const patchSwarm = (updater: (cur: SwarmState) => SwarmState) => {
          setMessages((prev) =>
            prev.map((m) => (m.swarm?.id === missionId ? { ...m, swarm: updater(m.swarm) } : m)),
          );
        };

        void streamNdjson(
          "/api/reo/mission",
          { prompt: q, missionId },
          (ev) => {
            if (ev.type === "mission") {
              const ag = Array.isArray(ev.agents) ? ev.agents.join(", ") : "";
              setMissionSub(ev.status === "started" ? `Active agents: ${ag}` : `Completed (${ag})`);
              if (ev.status === "done") {
                patchSwarm((cur) => ({ ...cur, status: "done" }));
                setActiveMissionId((curId) => (curId === missionId ? null : curId));
                apiGet<{ agents: AgentLite[] }>("/api/reo/agents").then((r) => {
                  if (r.ok) setAgents(r.data.agents || []);
                });
              }
            } else if (ev.type === "agent") {
              const nextAg = {
                agent: String(ev.agent || ""),
                name: String(ev.name || ev.agent || ""),
                status: (ev.status as "queued" | "running" | "done" | "error" | "skipped") || "queued",
                detail: typeof ev.detail === "string" ? ev.detail : undefined,
                createdBy: ev.createdBy as "reo" | "user" | "system" | undefined,
              };
              patchSwarm((cur) => {
                const idx = cur.agents.findIndex((a) => a.agent === nextAg.agent);
                const agentsList = idx < 0 ? [...cur.agents, nextAg] : cur.agents.map((a, i) => (i === idx ? nextAg : a));
                return { ...cur, agents: agentsList };
              });
            } else if (ev.type === "plan" && Array.isArray(ev.steps)) {
              setPlanSteps(ev.steps as MissionStep[]);
            } else if (ev.type === "tool") {
              const tl = {
                agent: String(ev.agent || ""),
                tool: String(ev.tool || ""),
                status: String(ev.status || ""),
                detail: String(ev.detail || ""),
                output: ev.output,
              };
              setToolLogs((prev) => [...prev, tl]);
              patchSwarm((cur) => ({
                ...cur,
                tools: [...cur.tools, { agent: tl.agent, tool: tl.tool, status: tl.status, detail: tl.detail }],
              }));
            } else if (ev.type === "chat") {
              patchSwarm((cur) => ({
                ...cur,
                chat: [...cur.chat, { from: ev.from === "user" ? "user" : "reo", text: String(ev.text || ""), action: typeof ev.action === "string" ? ev.action : undefined }],
              }));
            } else if (ev.type === "learned") {
              const summary = String(ev.summary || "");
              if (summary) patchSwarm((cur) => ({ ...cur, learned: [...cur.learned, summary] }));
            } else if (ev.type === "defect" && ev.defect) {
              const d = ev.defect as { id: string; title: string };
              setAutoDefects((prev) => [...prev, d]);
              patchSwarm((cur) => ({
                ...cur,
                defects: cur.defects.some((x) => x.id === d.id) ? cur.defects : [...cur.defects, d],
              }));
              toast(`Defect filed: ${d.id}`);
            } else if (ev.type === "verdict") {
              patchSwarm((cur) => ({ ...cur, verdict: String(ev.verdict || "") }));
            }
          },
        ).finally(() => {
          patchSwarm((cur) => (cur.status === "running" ? { ...cur, status: "done" } : cur));
          setActiveMissionId((curId) => (curId === missionId ? null : curId));
        });
        return;
      }

      setBusy(true);
      const started = Date.now();
      const work: WorkStep[] = [];
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      const run = ++runSeq.current;

      const startedIn = activeRef.current;
      let cid = startedIn;
      if (!cid) {
        const created = await apiPost<{ id: string }>("/api/chats", {});
        if (created.ok && created.data.id) {
          cid = created.data.id;
          if (activeRef.current === startedIn) {
            activeRef.current = cid;
            setActiveId(cid);
          }
        }
      }
      // The person may open another chat while this one is answering; its replies must stay here.
      const here = () => activeRef.current === cid;

      if (here()) {
        setMessages((prev) => [
          ...prev,
          { role: "user", text: q, ...(withFiles ? { attachments: files } : {}) },
          { role: "assistant", text: "Working...", pending: true, run },
        ]);
      }
      let answered = false;
      let failed = false;
      const reply = (msg: Omit<ChatMsg, "role">) => {
        if (!msg.pending) answered = true;
        failed = Boolean(msg.error);
        if (!here()) return;
        setMessages((prev) => {
          const next: ChatMsg = { role: "assistant", ...msg, run };
          const at = prev.findIndex((m) => m.run === run);
          return at < 0 ? [...prev, next] : prev.map((m, i) => (i === at ? next : m));
        });
      };
      let output = "";
      let streamed = "";
      let approvals: ApprovalInfo[] = [];
      let fqView: FqView | undefined;
      let clarify: Clarify | undefined;
      let card: ChatCard | undefined;
      activity.current = { at: Date.now(), step: "" };

      if (runner) {
        let finished = false;
        await streamNdjson(
          "/api/command",
          { line: q, chatId: cid },
          (ev) => {
            activity.current = { at: Date.now(), step: "running the command" };
            if (ev.type === "output") {
              output += String(ev.chunk || "");
              reply({ text: output, pending: !output });
            } else if (ev.type === "done") {
              finished = true;
              const note = ev.timedOut ? "\n\nStopped: it ran too long." : "";
              reply({ text: (output.trimEnd() || "(no output)") + note, error: ev.code !== 0 });
            } else if (ev.type === "error") {
              finished = true;
              reply({ text: errorText(ev.message), error: true });
            }
          },
          ctrl.signal,
        ).catch(() => {});
        if (!finished && !ctrl.signal.aborted) reply({ text: output || "The command did not finish.", error: true });
      } else if (cid) {
        await confirmedStream(
          `/api/chats/${cid}/ask`,
          { question: q, ...(withFiles ? { attachments: files!.map((f) => f.id) } : {}), notesOnly, ...(webSearch && !notesOnly ? { webSearch: true } : {}), ...(agentOn ? {} : { agent: false }), ...(opts?.mission ? { mission: true } : {}), ...(skill && agentOn && !notesOnly ? { skill: skill.name } : {}), ...(choice === "agent" ? { mode: "ask" } : {}) },
          (ev) => {
            activity.current = { at: Date.now(), step: activity.current.step };
            if (ev.type === "delta" && typeof ev.text === "string") {
              // Answer text as the model writes it (only when the backend can stream; others send it whole).
              streamed += ev.text;
              reply({ text: streamed, pending: true, streaming: true, approvals: [...approvals], work: { secs: Math.max(1, Math.round((Date.now() - started) / 1000)), steps: [...work] } });
            } else if (ev.type === "fullqa" && ev.event && typeof ev.event === "object") {
              fqView = applyFullQaEvent(fqView ?? emptyView(), ev.event as Record<string, unknown>);
              reply({ text: "", pending: true, streaming: true, fullQa: fqView });
            } else if (ev.type === "card") {
              card = asCard(ev.card) ?? card;
              reply({ text: streamed, pending: true, streaming: true, ...(card ? { card } : {}), work: { secs: Math.max(1, Math.round((Date.now() - started) / 1000)), steps: [...work] } });
            } else if (ev.type === "approval" && ev.approval && typeof ev.approval === "object") {
              approvals = upsertById(approvals, ev.approval as ApprovalInfo);
              reply({ text: streamed || "Working...", pending: true, streaming: streamed !== "", approvals: [...approvals], work: { secs: Math.max(1, Math.round((Date.now() - started) / 1000)), steps: [...work] } });
            } else if (ev.type === "todos" && Array.isArray(ev.items)) {
              if (here()) setTodos(ev.items as Todo[]);
            } else if (ev.type === "needs-input" && Array.isArray(ev.options)) {
              clarify = { question: String(ev.question || ""), options: ev.options as Clarify["options"] };
            } else if (ev.type === "mission") {
              setMissionTick((n) => n + 1);
              reply({ text: "Started as a background mission. You can open another chat or page; progress shows in this chat and under Missions, and the answer is saved here when it ends." });
            } else if (ev.type === "step" && ev.step && typeof ev.step === "object") {
              // Each real step shows as it happens (Show work), not only at the end.
              const st = ev.step as { id?: string; label?: string; status?: string };
              const row: WorkStep = { id: String(st.id ?? ""), label: String(st.label ?? ""), status: String(st.status ?? "") };
              const at = work.findIndex((w) => w.id === row.id);
              if (at >= 0) work[at] = row; else work.push(row);
              activity.current = { at: Date.now(), step: friendlyStep(row.label) };
              reply({ text: streamed || "Working...", pending: true, streaming: streamed !== "", approvals: [...approvals], work: { secs: Math.max(1, Math.round((Date.now() - started) / 1000)), steps: [...work] } });
            } else if (ev.type === "answer") {
              const ni = (ev.needsInput as Clarify | undefined) ?? clarify;
              reply({
                ...(ni && Array.isArray(ni.options) ? { needsInput: ni } : {}),
                text: String(ev.text || ""),
                sources: Array.isArray(ev.sources) ? (ev.sources as ChatMsg["sources"]) : [],
                ...(approvals.length ? { approvals } : {}),
                ...(fqView?.result ? { fullQa: fqView } : {}),
                ...((asCard(ev.card) ?? card) ? { card: (asCard(ev.card) ?? card)! } : {}),
                ...(Array.isArray(ev.created) && ev.created.length ? { created: ev.created as CreatedInfo[] } : {}),
                work: work.length ? { secs: Math.max(1, Math.round((Date.now() - started) / 1000)), steps: work } : undefined,
              });
            } else if (ev.type === "error") {
              // A "no" at the confirm question is a choice, not a failure.
              if (ev.error === CANCELLED) reply({ text: "Cancelled. Nothing was run." });
              else reply({ text: errorText(ev.message), error: true });
            }
          },
          ctrl.signal,
        ).catch(() => {});
      }

      if (ctrl.signal.aborted) {
        if (!answered) {
          const note = "Stopped waiting. The engine may still finish this and save the result in the chat.";
          reply({ text: output ? `${output.trimEnd()}\n\n${note}` : note, error: true });
        }
      } else {
        if (!answered) reply({ text: "No reply arrived. Check that the engine is running, then try again.", error: true });
        notifyReply(failed);
      }
      setBusy(false);
      refreshChats();
    },
    [busy, activeMissionId, notesOnly, webSearch, agentOn, runnerNames, skill],
  );

  React.useEffect(() => {
    refreshChats();
    refreshBrain();
    apiGet<{ commands?: { name: string }[] }>("/api/commands").then((r) => {
      if (r.ok && r.data.commands) setRunnerNames(r.data.commands.map((c) => c.name));
    });
    apiGet<{ agents: AgentLite[] }>("/api/reo/agents").then((r) => {
      if (r.ok) setAgents(r.data.agents || []);
    });
  }, [refreshBrain]);

  React.useEffect(() => {
    if (resetKey > 0) newChat();
  }, [resetKey, newChat]);

  React.useEffect(() => {
    if (initialPrompt) {
      const p = initialPrompt;
      onClearInitial();
      runPrompt(p);
    }
  }, [initialPrompt, onClearInitial, runPrompt]);

  const findingRef = React.useRef(false);
  findingRef.current = findOpen;
  React.useEffect(() => {
    // While finding, the view stays on the match.
    if (!findingRef.current) endRef.current?.scrollIntoView({ behavior: appearance.reduceMotion ? "auto" : "smooth" });
  }, [messages, appearance.reduceMotion]);

  const openedRequest = React.useRef(0);
  React.useEffect(() => {
    if (openRequest && openRequest.n !== openedRequest.current) {
      openedRequest.current = openRequest.n;
      openChat(openRequest.id);
    }
    // openChat reads only refs and state setters, so the request alone decides when this runs.
  }, [openRequest]);

  useShortcut(
    "findInChat",
    () => {
      setFindOpen(true);
      setFindFocus((n) => n + 1);
    },
    active && messages.length > 0,
  );
  useShortcut("focusComposer", () => inputRef.current?.focus(), active);
  useShortcut("toggleCanvas", () => setHarnessOpen((o) => !o), active);

  function attachFiles(files: FileList | File[]) {
    const incoming = Array.from(files);
    if (incoming.length === 0) return;
    const room = Math.max(0, MAX_FILES_PER_MESSAGE - attachments.length);
    if (room === 0) {
      toast.error(`You can attach up to ${MAX_FILES_PER_MESSAGE} files per message.`);
      return;
    }
    if (incoming.length > room) toast(`Only the first ${room} file${room === 1 ? "" : "s"} were attached (max ${MAX_FILES_PER_MESSAGE}).`);
    const added = incoming.slice(0, room).map((file): AttachedFile => ({
      key: `${file.name}-${file.size}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      file,
      name: file.name,
      size: file.size,
      ...(file.size > MAX_UPLOAD_BYTES ? { error: `Too large (limit ${formatBytes(MAX_UPLOAD_BYTES)})` } : file.size === 0 ? { error: "The file is empty" } : {}),
    }));
    setAttachments((prev) => [...prev, ...added]);
  }

  const typed = input.trim();
  const fits = typed.length <= MAX_MESSAGE_CHARS;
  const hasBadFile = attachments.some((a) => a.error && !a.uploading);
  const canSend = (typed.length > 0 || attachments.length > 0) && fits && !uploading && !hasBadFile;
  const showMeter = typed.length > MAX_MESSAGE_CHARS * 0.75;

  async function submit(mission = false) {
    // While a reply is running the typed text stays in the box.
    if (busy || uploading || !canSend) return;
    if (attachments.length === 0) {
      setInput("");
      void runPrompt(typed, undefined, mission ? { mission: true } : undefined);
      return;
    }
    // Files belong to a chat: make one first if this is a new chat, then upload what is not uploaded yet.
    setUploading(true);
    let cid = activeRef.current;
    if (!cid) {
      const created = await apiPost<{ id: string }>("/api/chats", {});
      if (!created.ok || !created.data.id) {
        setUploading(false);
        return void toast.error(created.error || "Could not start a chat for these files.");
      }
      cid = created.data.id;
      activeRef.current = cid;
      setActiveId(cid);
    }
    const sent: AttachmentInfo[] = [];
    const next = [...attachments];
    for (let i = 0; i < next.length; i++) {
      const f = next[i]!;
      if (f.id && f.status) {
        sent.push(f as unknown as AttachmentInfo);
        continue;
      }
      next[i] = { ...f, uploading: true };
      setAttachments([...next]);
      const r = await apiUpload<{ attachment: AttachmentInfo }>(`/api/chats/${cid}/attachments?name=${encodeURIComponent(f.name)}`, f.file!);
      if (!r.ok) {
        next[i] = { ...f, uploading: false, error: r.error || "Upload failed" };
        setAttachments([...next]);
        setUploading(false);
        return;
      }
      const meta = r.data.attachment;
      next[i] = { ...f, ...meta, uploading: false };
      sent.push(meta);
    }
    setUploading(false);
    setInput("");
    setAttachments([]);
    void runPrompt(typed, sent, mission ? { mission: true } : undefined);
  }

  /** Up and down arrows bring back messages already sent in this chat. */
  function recallKey(e: React.KeyboardEvent<HTMLTextAreaElement>): boolean {
    if ((e.key !== "ArrowUp" && e.key !== "ArrowDown") || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return false;
    const sent = recallable(messages);
    const now = recall.current && sent[recall.current.index] === input ? recall.current : null;
    const box = e.currentTarget;
    let next: string;
    if (e.key === "ArrowUp") {
      if ((!now && input !== "") || !sent.length || box.value.slice(0, box.selectionStart).includes("\n")) return false;
      const index = now ? Math.max(0, now.index - 1) : sent.length - 1;
      recall.current = { index, draft: now ? now.draft : input };
      next = sent[index];
    } else {
      if (!now || box.value.slice(box.selectionEnd).includes("\n")) return false;
      const index = now.index + 1;
      next = index < sent.length ? sent[index] : now.draft;
      recall.current = index < sent.length ? { index, draft: now.draft } : null;
    }
    e.preventDefault();
    setInput(next);
    return true;
  }

  function editAgain(text: string) {
    setInput((v) => (v.trim() ? `${v}\n${text}` : text));
    inputRef.current?.focus();
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.success("Copied");
    } catch {
      toast.error("Could not copy");
    }
  }

  const mention = /(?:^|\s)@(\w*)$/.exec(input);
  const mentionAgents = mention
    ? agents.filter((a) => a.id.toLowerCase().startsWith(mention[1].toLowerCase())).slice(0, 6)
    : [];

  // The command menu shows while the first word of a "/" line is still being typed.
  const slash = /^\/([a-z]*)$/i.exec(input);
  const slashItems = slash ? SLASH_MENU.filter((c) => c.name.startsWith(slash[1].toLowerCase())) : [];

  function pickCommand(name: string) {
    setInput(`/${name} `);
    inputRef.current?.focus();
  }


  const modelPicker = brain ? (
    <ChatModelPicker
      backends={brain.backends}
      catalogue={brain.models.catalogue}
      pickedBackend={brain.picked}
      currentModels={brain.models.current}
      disabled={busy}
      onSelect={switchModel}
    />
  ) : null;

  // In an empty chat the composer sits mid-page, where a menu above it would be cut off.
  const menuSide = messages.length === 0 ? "top-full mt-2" : "bottom-full mb-2";

  const botMood = busy
    ? ("thinking" as const)
    : justReplied
      ? ("happy" as const)
      : input.trim().length > 0
        ? ("typing" as const)
        : ("idle" as const);

  const typingGaze = input.trim().length > 0 ? Math.min(-0.22, -0.88 + Math.min(input.length, 90) * 0.007) : 0;

  const lastMessage = messages[messages.length - 1];
  const contextNow = meter({
    question: typed.length,
    history: messages.filter((m) => !m.error && !m.pending).map((m) => m.text.length),
    // A file not read yet is counted by its size, when it is a text file.
    attachments: [...attachments, ...messages.flatMap((m) => m.attachments ?? [])].reduce((n, a) => n + (a.chars ?? ("file" in a && a.file && kindOfName(a.name) === "text" ? a.size : 0)), 0),
    memory: notesOnly ? 0 : memoryChars,
    skill: skill && agentOn && !notesOnly ? skill.chars : 0,
    modelId: brain?.picked ? brain.models.current[brain.picked] : undefined,
  });
  // With a file and no words yet, REO asks what to do with it when the kind of file does not say.
  const fileAsk = !typed && attachments.length === 1 && !attachments[0]!.error ? triage({ name: attachments[0]!.name, kind: attachments[0]!.kind ?? kindOfName(attachments[0]!.name), status: attachments[0]!.status }) : null;

  const composer = (
    <div className="group/composer relative mx-auto w-full max-w-(--chat-width,48rem)">
      {messages.length > 0 && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-14 right-5 z-0 flex items-start gap-1.5"
        >
          <AnimatePresence>
            {busy && (
              <motion.div
                key="thinking-cloud"
                initial={{ opacity: 0, scale: 0.85, y: 4 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.85, y: 4 }}
                transition={{ type: "spring", stiffness: 360, damping: 24 }}
                className="relative -mt-2 flex items-center gap-1 rounded-2xl border bg-card/95 px-2.5 py-1 text-[11px] font-medium text-muted-foreground shadow-sm backdrop-blur-xs"
              >
                <span>Thinking</span>
                <span className="inline-flex gap-0.5" aria-hidden="true">
                  <motion.span
                    animate={{ opacity: [0.3, 1, 0.3] }}
                    transition={{ duration: 1.1, repeat: Infinity, delay: 0 }}
                  >
                    ·
                  </motion.span>
                  <motion.span
                    animate={{ opacity: [0.3, 1, 0.3] }}
                    transition={{ duration: 1.1, repeat: Infinity, delay: 0.2 }}
                  >
                    ·
                  </motion.span>
                  <motion.span
                    animate={{ opacity: [0.3, 1, 0.3] }}
                    transition={{ duration: 1.1, repeat: Infinity, delay: 0.4 }}
                  >
                    ·
                  </motion.span>
                </span>
                <span className="bg-card/95 border-border absolute -right-1.5 bottom-0.5 size-2 rounded-full border" />
                <span className="bg-card/95 border-border absolute -right-3 -bottom-1 size-1.5 rounded-full border" />
              </motion.div>
            )}
          </AnimatePresence>
          <motion.div
            animate={
              botMood === "typing"
                ? { y: -2, rotate: -5, scale: 1.05 }
                : botMood === "happy"
                  ? { y: 4, rotate: [0, -3, 2, 0], scale: 1.03 }
                  : botMood === "thinking"
                    ? { y: 8, rotate: 0, scale: 1 }
                    : { y: 20, rotate: 0, scale: 0.94 }
            }
            transition={{ type: "spring", stiffness: 320, damping: 24 }}
          >
            <ErrorBoundary what="The animation" fallback={null}>
              <React.Suspense fallback={null}>
                <ReoBot3D
                  active={active && messages.length > 0}
                  typing={input.trim().length > 0}
                  gazeX={typingGaze}
                  floating={false}
                  mood={botMood}
                  compact
                  className="h-20 w-24 sm:h-20 sm:w-24"
                />
              </React.Suspense>
            </ErrorBoundary>
          </motion.div>
        </div>
      )}
      <TodoPanel items={todos} disabled={busy} onChange={(items) => void saveTodos(items)} />
      {busy && <SlowNotice activity={activity} />}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes("Files")) {
            e.preventDefault();
            setDragOver(true);
          }
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          if (e.dataTransfer.files.length > 0) attachFiles(e.dataTransfer.files);
        }}
        data-glass-surface="card"
        className={cn(
          "bg-card relative z-10 rounded-3xl border p-3 shadow-xs transition-colors",
          dragOver && "border-primary bg-primary/5",
        )}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          aria-label="Upload files or resources"
          onChange={(e) => {
            if (e.target.files) attachFiles(e.target.files);
            e.target.value = "";
          }}
        />
        {mentionAgents.length > 0 && (
          <div data-glass-surface="popover" className={cn("bg-popover absolute right-3 left-3 z-10 rounded-2xl border p-1 shadow-md", menuSide)}>
            {mentionAgents.map((a) => (
              <button
                key={a.id}
                type="button"
                onClick={() => setInput((v) => v.replace(/@\w*$/, `@${a.id} `))}
                className="hover:bg-muted flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm"
              >
                <Bot className="size-4 shrink-0" />
                <span className="font-medium">@{a.id}</span>
                <span className="text-muted-foreground min-w-0 truncate text-xs">{a.role}</span>
              </button>
            ))}
          </div>
        )}
        {slashItems.length > 0 && (
          <div data-glass-surface="popover" className={cn("bg-popover absolute right-3 left-3 z-10 max-h-72 overflow-y-auto rounded-2xl border p-1 shadow-md", menuSide)}>
            {slashItems.map((c) => (
              <button
                key={c.name}
                type="button"
                onClick={() => pickCommand(c.name)}
                className="hover:bg-muted flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm"
              >
                <span className="shrink-0 font-mono text-xs font-medium">{c.usage}</span>
                <span className="text-muted-foreground min-w-0 truncate text-xs">{c.help}</span>
              </button>
            ))}
          </div>
        )}
        {attachments.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-2.5 px-1 pt-1.5">
            {attachments.map((a) => (
              <FileCard
                key={a.key}
                file={a}
                variant="composer"
                onOpen={a.id ? () => setViewer(a) : undefined}
                onRemove={
                  uploading
                    ? undefined
                    : () => {
                        if (a.id && activeRef.current) void apiDelete(`/api/chats/${activeRef.current}/attachments/${a.id}`);
                        setAttachments((prev) => prev.filter((x) => x.key !== a.key));
                      }
                }
              />
            ))}
          </div>
        )}
        {fileAsk?.question && (
          <div className="mb-1.5 flex flex-wrap items-center gap-1.5 px-2 text-xs">
            <span className="text-muted-foreground">{fileAsk.what} {fileAsk.question}</span>
            {fileAsk.choices?.map((c) => (
              <Button key={c} type="button" variant="outline" size="sm" className="h-6 rounded-full px-2 text-[11px]" onClick={() => { setInput(c); inputRef.current?.focus(); }}>
                {c}
              </Button>
            ))}
          </div>
        )}
        {activeMissionId && (
          <div className="mb-1.5 flex items-center justify-between gap-2 rounded-full border border-primary/30 bg-primary/5 px-3 py-1 text-xs">
            <span>Swarm running — messages steer the swarm (<code>stop</code>, <code>skip &lt;agent&gt;</code>, <code>@agent</code>) or ask a question concurrently.</span>
          </div>
        )}
        <Textarea
          ref={inputRef}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            // Tab completes the first menu entry. Enter always sends what was typed.
            if (e.key === "Tab" && !e.shiftKey && slashItems.length > 0 && input.length > 1) {
              e.preventDefault();
              pickCommand(slashItems[0].name);
              return;
            }
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
              return;
            }
            if (slashItems.length === 0 && mentionAgents.length === 0) recallKey(e);
          }}
          placeholder="Ask a question, type @ for an agent or / for a command..."
          className="max-h-52 min-h-20 resize-none border-0 bg-transparent px-2 shadow-none focus-visible:ring-0"
          aria-label="Message"
        />
        {showMeter && (
          <p role={fits ? "status" : "alert"} className={cn("px-2 text-xs", fits ? "text-muted-foreground" : "text-destructive")} title={HISTORY_NOTE}>
            {typed.length.toLocaleString()} / {MAX_MESSAGE_CHARS.toLocaleString()} characters.
            {!fits && ` Too long to send: remove ${(typed.length - MAX_MESSAGE_CHARS).toLocaleString()} characters.`}
          </p>
        )}
        <div className="border-border/50 mt-2 flex flex-wrap items-center justify-between gap-2 border-t pt-2">
          <div className="flex min-w-0 flex-wrap items-center gap-1">
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              className="size-7 rounded-full"
              aria-label="Attach files or resources"
              title="Attach files or resources"
              disabled={busy || uploading}
              onClick={() => fileInputRef.current?.click()}
            >
              <Paperclip className="size-3.5" />
            </Button>
            <SavedPrompts draft={input} onInsert={editAgain} />
            {modelPicker}
            <SkillPicker picked={skill} disabled={!agentOn || notesOnly} onPick={setSkill} />
            <Button
              type="button"
              size="sm"
              variant={showWork ? "secondary" : "ghost"}
              aria-pressed={showWork}
              onClick={() => setShowWork((v) => !v)}
              title="Show or hide agent steps and tool calls"
              className="h-7 gap-1 rounded-full px-2.5 text-[11px]"
            >
              <Eye className="size-3" />
              Work
            </Button>
            <Button
              type="button"
              size="sm"
              variant={notesOnly ? "secondary" : "ghost"}
              aria-pressed={notesOnly}
              onClick={() => { if (!notesOnly) setWebSearch(false); setNotesOnly(!notesOnly); }}
              title="Answer only from indexed Vault notes"
              className="h-7 gap-1 rounded-full px-2.5 text-[11px]"
            >
              <BookOpen className="size-3" />
              Notes
            </Button>
            <Button
              type="button"
              size="sm"
              variant={webSearch ? "secondary" : "ghost"}
              aria-pressed={webSearch}
              disabled={notesOnly}
              onClick={() => setWebSearch((v) => !v)}
              title="Include masked web search"
              className="h-7 gap-1 rounded-full px-2.5 text-[11px]"
            >
              <Globe className="size-3" />
              Web
            </Button>
            <Button
              type="button"
              size="sm"
              variant={agentOn && !notesOnly ? "secondary" : "ghost"}
              aria-pressed={agentOn && !notesOnly}
              disabled={notesOnly}
              title="Agent: the model may ask REO to look things up (files, notes, git history, defects) and, when you ask, save follow-ups, tasks, proposed notes or defect drafts in REO. Opening a file or link needs your Approve. It never changes repositories or any ERP. Turn off for a single plain answer."
              onClick={() => setAgentOn((v) => !v)}
              className="h-7 gap-1 rounded-full px-2.5 text-[11px]"
            >
              <Bot className="size-3" />
              Agent
            </Button>
          </div>
          {busy ? (
            <Button type="button" size="icon-sm" variant="destructive" className="ml-auto size-8 shrink-0 rounded-full" aria-label="Stop" onClick={() => abortRef.current?.abort()}>
              <Square className="size-3.5" />
            </Button>
          ) : (
            <div className="ml-auto flex shrink-0 items-center gap-1.5">
              {agentOn && !notesOnly && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 gap-1 rounded-full px-2.5 text-[11px]"
                  disabled={!canSend || missionList.length >= 1}
                  title="Run as a background mission: the engine keeps working while you use other pages. One per chat, two at once."
                  onClick={() => void submit(true)}
                >
                  <Play className="size-3" />
                  Mission
                </Button>
              )}
              <Button type="submit" size="icon-sm" className="size-8 rounded-full" aria-label="Send" disabled={!canSend}>
                <ArrowUp className="size-4" />
              </Button>
            </div>
          )}
        </div>
      </form>
    </div>
  );

  const canvas = (
    <div className="flex min-h-0 flex-1 flex-col gap-3 p-4">
      {planSteps.length === 0 && toolLogs.length === 0 && autoDefects.length === 0 && (
        <div className="text-muted-foreground rounded-2xl border border-dashed p-6 text-center text-xs">
          Mission plan, tool calls and auto-filed defects appear here when you run an agent such as @qa or @security.
        </div>
      )}

      {!showWork && (planSteps.length > 0 || toolLogs.length > 0) && (
        <div className="text-muted-foreground rounded-2xl border border-dashed p-4 text-xs">
          Steps are hidden. Turn on &quot;Show work&quot; in the composer to see the plan and tool calls.
        </div>
      )}

      {showWork && planSteps.length > 0 && (
        <Card className="gap-3 py-4">
          <CardHeader className="px-4">
            <CardTitle className="text-sm">Mission plan</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 px-4">
            {planSteps.map((st) => (
              <div key={st.id} className="flex items-center justify-between gap-2 text-xs">
                <span className="min-w-0 truncate">
                  <span className="text-muted-foreground uppercase">{st.agent}</span> · {st.title}
                </span>
                <Badge variant={statusVariant(st.status)}>{st.status}</Badge>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {showWork &&
        toolLogs.map((tl, idx) => (
          <Collapsible key={idx}>
            <Card className="gap-2 py-3">
              <CardHeader className="px-4">
                <div className="flex items-center justify-between gap-2">
                  <CardTitle className="min-w-0 truncate text-xs">
                    {tl.agent.toUpperCase()} · {tl.tool}
                  </CardTitle>
                  <Badge variant={statusVariant(tl.status)}>{tl.status}</Badge>
                </div>
                <CardDescription className="text-xs break-words">{tl.detail}</CardDescription>
              </CardHeader>
              {tl.output !== undefined && (
                <CardContent className="px-4">
                  <CollapsibleTrigger asChild>
                    <Button variant="ghost" size="sm" className="-ml-2 h-7 text-xs">
                      <ChevronDown />
                      Output
                    </Button>
                  </CollapsibleTrigger>
                  <CollapsibleContent>
                    <pre className="bg-muted mt-2 max-h-40 overflow-auto rounded-md p-2 text-[11px]">
                      {JSON.stringify(tl.output, null, 2).slice(0, 600)}
                    </pre>
                  </CollapsibleContent>
                </CardContent>
              )}
            </Card>
          </Collapsible>
        ))}

      {autoDefects.map((d) => (
        <Card key={d.id} className="gap-2 py-4">
          <CardHeader className="px-4">
            <CardTitle className="text-sm">Auto-filed defect {d.id}</CardTitle>
            <CardDescription className="text-xs break-words">{d.title}</CardDescription>
          </CardHeader>
          <CardContent className="px-4">
            <Button variant="outline" size="sm" onClick={onOpenDefects}>
              Open in Defects
            </Button>
          </CardContent>
        </Card>
      ))}
    </div>
  );

  const empty = messages.length === 0;

  const conversation = (
    <div className="relative flex h-full min-w-0 flex-col">
      <div className="absolute top-2 right-3 z-10 flex items-center gap-2">
        {routeNotice && !findOpen && <Badge variant="outline" className="max-w-64"><span className="truncate">{routeNotice}</span></Badge>}
        {findOpen && !empty && (
          <FindBar
            query={findQuery}
            onQuery={setFindQuery}
            onClose={() => {
              setFindOpen(false);
              setFindQuery("");
              inputRef.current?.focus();
            }}
            scope={messagesBox}
            messages={messages}
            focusRequest={findFocus}
          />
        )}
        {!empty && !findOpen && (
          <>
            <Button
              variant="ghost"
              size="icon"
              aria-label="Find in this chat"
              title="Find in this chat"
              onClick={() => {
                setFindOpen(true);
                setFindFocus((n) => n + 1);
              }}
            >
              <Search />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label="Copy chat as Markdown"
              title="Copy chat as Markdown"
              onClick={() => copy(chatMarkdown(chatTitle(chats.find((c) => c.id === activeId)?.title), messages))}
            >
              <Copy />
            </Button>
          </>
        )}
        <Button variant="ghost" size="icon" aria-label="Toggle Execution Canvas" aria-pressed={harnessOpen} onClick={() => setHarnessOpen((o) => !o)}>
          <PanelRight />
        </Button>
      </div>

      {empty ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
          <div className="mx-auto my-auto flex w-full max-w-(--chat-width,48rem) flex-col gap-4 px-4 py-4 sm:gap-5">
            <div className="flex flex-col items-center gap-1.5">
              <ErrorBoundary what="The animation" fallback={<BrandAvatar className="size-16" />}>
                <React.Suspense fallback={<BrandAvatar className="size-16" />}>
                  <ReoBot3D
                    active={active && empty}
                    typing={input.trim().length > 0}
                    gazeX={presetGaze}
                    className="h-36 w-48 sm:h-40 sm:w-56"
                  />
                </React.Suspense>
              </ErrorBoundary>
              <h2 className="text-center text-3xl font-semibold tracking-tight">What should we check today?</h2>
            </div>
            {composer}
            {active && <OnboardingChecklist onOpenSettings={onOpenSettings} />}
            {active && <RepeatSuggestion />}
            <div className="grid gap-3 sm:grid-cols-2">
              {PRESETS.map((p, idx) => (
                <button
                  key={p.prompt}
                  type="button"
                  onMouseEnter={() => setPresetGaze(idx % 2 === 0 ? -0.45 : 0.45)}
                  onMouseLeave={() => setPresetGaze(0)}
                  onClick={() => runPrompt(p.prompt)}
                  className="hover:bg-muted focus-visible:ring-ring/50 flex items-start gap-3 rounded-2xl border p-4 text-left transition-colors focus-visible:ring-[3px] focus-visible:outline-none"
                >
                  <span className="bg-muted flex size-10 shrink-0 items-center justify-center rounded-xl">
                    <p.icon className="size-4" />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-sm font-medium">{p.title}</span>
                    <span className="text-muted-foreground block text-xs">{p.desc}</span>
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : (
        <>
          <ScrollArea className="min-h-0 flex-1">
            <div ref={messagesBox} className="mx-auto flex w-full max-w-(--chat-width,48rem) flex-col gap-6 p-4 pt-12 md:p-6 md:pt-12">
              {messages.map((m, i) => {
                const isUser = m.role === "user";
                if (isUser) {
                  const old = m.attachments?.length ? { files: [] as { name: string; detail: string }[], rest: m.text } : legacyAttachments(m.text);
                  const shown = old.rest;
                  return (
                    <div key={i} className="group flex flex-col items-end gap-1.5">
                      {(m.attachments?.length || old.files.length > 0) && (
                        <div className="flex max-w-[85%] flex-wrap justify-end gap-2">
                          {(m.attachments ?? []).map((a) => (
                            <FileCard key={a.id} file={a} variant="sent" onOpen={() => setViewer(a)} />
                          ))}
                          {old.files.map((f, k) => (
                            <FileCard key={`old-${k}`} file={{ name: f.name, size: 0, legacy: true }} variant="sent" />
                          ))}
                        </div>
                      )}
                      {shown && (
                      <div className="bg-primary text-primary-foreground max-w-[85%] rounded-3xl px-4 py-2.5 text-sm leading-relaxed break-words whitespace-pre-wrap">
                        <Marked text={shown} query={findOpen ? findQuery : ""} />
                      </div>
                      )}
                      <div className="flex opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                        <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => editAgain(m.text)}>
                          <RotateCcw />
                          Use again
                        </Button>
                        <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => copy(m.text)}>
                          <Copy />
                          Copy
                        </Button>
                      </div>
                    </div>
                  );
                }
                return (
                  <div key={i} className="group flex gap-3">
                    <AssistantAvatar />
                    <div className="flex min-w-0 flex-1 flex-col gap-2.5">
                      {showWork && m.work && (
                        <ExecutionChain
                          steps={m.work.steps}
                          secs={m.work.secs}
                          pending={Boolean(m.pending)}
                        />
                      )}
                      {m.swarm && (
                        <AgentSwarm
                          mission={m.swarm}
                          onOpenDefects={onOpenDefects}
                          onStop={(mid) => {
                            apiPost(`/api/reo/mission/${mid}/stop`, {}).catch(() => {});
                          }}
                        />
                      )}
                      {m.fullQa && (
                        <FullQaCard
                          view={"phases" in m.fullQa && "plan" in m.fullQa ? (m.fullQa as FqView) : viewFromResult(m.fullQa as FqResult)}
                          running={Boolean(m.pending)}
                          onStop={() => abortRef.current?.abort()}
                          onRerun={(app) => runPrompt(`do full QA test on ${app}`)}
                        />
                      )}
                      {m.card && (
                        <ActionCard
                          card={m.card}
                          canAnswer={m === lastMessage && !m.pending}
                          busy={busy || missionList.length > 0}
                          onYes={() => void runPrompt("Yes, run it")}
                          onNo={() => void runPrompt("No, not now")}
                          onOpenView={onOpenView}
                        />
                      )}
                      {(!m.swarm || m.text) && !(m.fullQa && m.pending) && !(m.card && !m.text) && (
                        <div
                          className={cn(
                            "text-sm leading-relaxed break-words",
                            m.error && "border-destructive text-destructive rounded-2xl border p-3",
                          )}
                        >
                          {m.pending && !m.streaming ? (
                            <Skeleton className="h-4 w-40" />
                          ) : (
                            <SafeText text={m.text} query={findOpen ? findQuery : ""} />
                          )}
                        </div>
                      )}
                      {m.needsInput && !m.pending && m === lastMessage && (
                        <ClarifyChoices
                          ask={m.needsInput}
                          disabled={busy || missionList.length > 0}
                          // Choices from the agent's question have ids o0..o4; they go as a plain question. The QA agent's keep QA routing.
                          onPick={(o) => void runPrompt(o.value, undefined, { choice: /^o\d$/.test(o.id) ? "agent" : "qa" })}
                        />
                      )}
                      {m.approvals?.map((a) => (
                        <ApprovalCardView key={a.id} card={a} onDecide={decideApproval} />
                      ))}
                      {m.created && m.created.length > 0 && <CreatedLinks items={m.created} onOpenView={onOpenView} />}
                      {m.sources && m.sources.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {m.sources.map((s) => (
                            <Badge key={s.ref} variant="outline" asChild className="max-w-full cursor-pointer">
                              <button type="button" onClick={() => openSource(s.ref, s.title)}>
                                <span className="truncate">{s.title || s.ref}</span>
                              </button>
                            </Badge>
                          ))}
                        </div>
                      )}
                      {m.text && !m.error && !m.pending && !m.streaming && (
                        <AnswerDocument request={messages[i - 1]?.role === "user" ? messages[i - 1]!.text : ""} answer={m.text} />
                      )}
                      {!m.pending && (
                        <div className="opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                          <Button variant="ghost" size="sm" className="-ml-2 h-7 text-xs" onClick={() => copy(m.text)}>
                            <Copy />
                            Copy
                          </Button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
              {missionList.map((mi) => (
                <div key={mi.id} className="flex gap-3">
                  <AssistantAvatar />
                  <div className="min-w-0 flex-1">
                    <MissionCard mission={mi} onCancel={cancelMission} onDecide={decideApproval} />
                  </div>
                </div>
              ))}
              <div ref={endRef} />
            </div>
          </ScrollArea>
          <div className="p-3 md:p-4">{composer}</div>
        </>
      )}
    </div>
  );

  const head =
    active && headSlot
      ? createPortal(
          <Button onClick={newChat} className="w-full group-data-[collapsible=icon]:hidden">
            <Plus />
            New chat
          </Button>,
          headSlot,
        )
      : null;

  const list =
    active && listSlot
      ? createPortal(
          <ChatList
            chats={chats}
            loaded={chatsLoaded}
            activeId={activeId}
            onOpen={openChat}
            onPin={(c) => updateChat(c.id, { pinned: !c.pinned })}
            onRename={(id, title) => updateChat(id, { title })}
            onCopy={copyChat}
            onDelete={setDeleteTarget}
          />,
          listSlot,
        )
      : null;

  return (
    <div className="flex h-full min-h-0 w-full min-w-0">
      {head}
      {list}

      <ResizablePanelGroup orientation="horizontal" className="min-w-0 flex-1">
        <ResizablePanel id="chat" minSize="40%">
          {conversation}
        </ResizablePanel>

        {isXl && harnessOpen && (
          <>
            <ResizableHandle withHandle />
            <ResizablePanel id="canvas" defaultSize="32%" minSize="22%" maxSize="50%">
              <aside className="flex h-full flex-col">
                <div className="p-4">
                  <h3 className="text-sm font-semibold">Execution Canvas</h3>
                  <p className="text-muted-foreground text-xs">{missionSub}</p>
                </div>
                <Separator />
                <ScrollArea className="min-h-0 flex-1">{canvas}</ScrollArea>
              </aside>
            </ResizablePanel>
          </>
        )}
      </ResizablePanelGroup>
      {!isXl && (
        <Sheet open={harnessOpen} onOpenChange={setHarnessOpen}>
          <SheetContent className="flex w-full flex-col gap-0 sm:max-w-md">
            <SheetHeader>
              <SheetTitle>Execution Canvas</SheetTitle>
              <SheetDescription>{missionSub}</SheetDescription>
            </SheetHeader>
            <ScrollArea className="min-h-0 flex-1">{canvas}</ScrollArea>
          </SheetContent>
        </Sheet>
      )}

      <AlertDialog open={deleteTarget !== null} onOpenChange={(o) => !o && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this chat?</AlertDialogTitle>
            <AlertDialogDescription>
              &quot;{chatTitle(deleteTarget?.title)}&quot; will be removed. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (deleteTarget) deleteChat(deleteTarget.id);
                setDeleteTarget(null);
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AttachmentViewer chatId={activeId} file={viewer} onClose={() => setViewer(null)} />

      <Sheet open={docSheet !== null} onOpenChange={(o) => !o && setDocSheet(null)}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
          <SheetHeader>
            <SheetTitle className="break-words">{docSheet?.title || "Source"}</SheetTitle>
            <SheetDescription>Source document</SheetDescription>
          </SheetHeader>
          <pre className="px-4 pb-4 font-mono text-xs break-words whitespace-pre-wrap">{docSheet?.content}</pre>
        </SheetContent>
      </Sheet>
    </div>
  );
}
