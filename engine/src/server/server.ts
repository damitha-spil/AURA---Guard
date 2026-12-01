// The local chat server. Treat it like a local admin tool: 127.0.0.1 only, a per-launch token,
// Host and Origin checks, capped bodies, an allowlist for static files, no CORS.

import { findProvider } from "../brain/providers.ts";
import { isModelBackend } from "../brain/models.ts";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PRODUCT_NAME } from "../brand.ts";
import { handleBrainRoute } from "./brain.ts";
import type { BrainRouteOptions } from "./brain.ts";
import { HttpError, MAX_BODY_BYTES, readJson, sendJson } from "./http.ts";
import { projectSummary, suggestions } from "./project.ts";
import { ChatStore } from "../chat/store.ts";
import { AttachmentStore, canOpen, isAttachmentId, MAX_FILES_PER_MESSAGE } from "../chat/attachments.ts";
import { ApprovalHub } from "../chat/approvals.ts";
import type { ApprovalCard } from "../chat/approvals.ts";
import { CreationLog } from "../chat/follow-through.ts";
import { addMemory as addUserMemory, listMemory as listUserMemory, MAX_MEMORIES, MAX_MEMORY_CHARS, memoryBlock, parseRemember, removeMemory as removeUserMemory, updateMemory as updateUserMemory, isMemoryId } from "../chat/memory.ts";
import { MAX_MISSIONS_RUNNING, MISSION_LOOP_MS, MissionManager } from "../chat/missions.ts";
import { listTodos, setTodos } from "../chat/todos.ts";
import { repeatedRequests } from "../chat/repeats.ts";
import { maskOutgoing as maskOutgoingForConfirm } from "../mask/mask.ts";
import { DEFAULT_OUTPUT_CAP, DEFAULT_TIME_LIMIT_MIN, MAX_CONCURRENT_SCHEDULE_RUNS, MAX_OUTPUT_CAP, MAX_TIME_LIMIT_MIN, Scheduler } from "../schedule/scheduler.ts";
import { SCHEDULE_TASKS, nextRun, parseSchedule } from "../schedule/parse.ts";
import { pickToolSet } from "../chat/agent-loop.ts";
import type { MissionView } from "../chat/missions.ts";
import { fileOpenCommand } from "./attachment-routes.ts";
import { createAttachmentRoutes } from "./attachment-routes.ts";
import type { AttachmentsInput } from "../chat/prompt.ts";
import { openDb } from "../index/db.ts";
import { dbPath } from "../config.ts";
import type { Db } from "../index/db.ts";
import { getDoc, search } from "../index/search.ts";
import { appVersion, buildOverview } from "./overview.ts";
import { loadVault } from "../vault/load.ts";
import { findNoteHygiene } from "../vault/hygiene.ts";
import { suggestLessonsForRepos } from "../vault/lessons.ts";
import { indexVault } from "../index/notes.ts";
import { revertNoteStatus, setNoteStatus } from "../rules/manage.ts";
import type { StatusSnapshot } from "../rules/manage.ts";
import { buildInbox, inboxNote, isNoteId, listReports, readReport, safeReportPath } from "./inbox.ts";
import { compareQaRuns, cuaDriverStatus, getQaRun, listGovernanceAndCost, listQaRuns, listQaSuite, safeQaScreenshotPath } from "../qa/harness_api.ts";
import { adviseDeveloper } from "../chat/advisor.ts";
import { buildPrReadinessReport } from "../prs/manager.ts";
import { runBackendQaSuite } from "../qa/backend_qa.ts";
import { LiveSessionController } from "../qa/dsl.ts";
import { buildPrEvidencePacket, runEvidence } from "../qa/evidence.ts";
import { runHealth } from "../health/health.ts";
import { applyTriageDecision, loadQaHints } from "../qa/judge.ts";
import type { TriageAction } from "../qa/judge.ts";
import { draftJourneyFromRecording } from "../qa/recorder.ts";
import type { RecordedEvent } from "../qa/recorder.ts";
import { buildBugSheet } from "../qa/defects.ts";
import { crawlDesktopApp, probeDesktopCrawlers } from "../qa/desktop_crawler.ts";
import { findFeatureEntry } from "../qa/feature_map.ts";
import { runOpenApiChecks } from "../qa/openapi.ts";
import { runSecurityProbes } from "../qa/security_probes.ts";
import { recommendDurableConstraint } from "../qe/constraints.ts";
import { analyzeRefinementAndKbDrift } from "../qe/refine.ts";
import { analyzeCommitTrajectory } from "../qe/trajectory.ts";
import { getSkill, listSkills, pickedSkillPrompt } from "../roles/skills.ts";
import type { SkillCategory } from "../roles/skills.ts";
import { PREBUILT_AGENTS, routeIntentToAgents } from "../agents/registry.ts";
import type { AgentId } from "../agents/registry.ts";
import { getEffectiveAgents, saveAgentProfile } from "../agents/profiles.ts";
import { runAgenticMission } from "../agents/runner.ts";
import { abortMission, listActiveMissions, postMissionMessage } from "../agents/mission-control.ts";
import {
  createCompositeTool,
  createCustomAgent,
  createGeneratedSkill,
  deleteCompositeTool,
  deleteCustomAgent,
  deleteGeneratedSkill,
  generatedSkillsDir,
  listCompositeTools,
  listCustomAgents,
  updateCompositeToolStatus,
  updateCustomAgentStatus,
} from "../agents/creations.ts";
import {
  deleteLesson,
  getLearnedRouting,
  loadLearningStore,
  recordFeedback as recordMissionFeedback,
  resetLearning,
} from "../learning/self-learning.ts";
import { addMemory, deleteMemory, listMemory, verifyMemory } from "../memory/qa-memory.ts";
import type { MemoryConfidence, MemoryLayer } from "../memory/qa-memory.ts";
import { deleteAutomationRule, listAutomationRules, listCheckpoints, upsertAutomationRule } from "../automation/harness.ts";
import type { TriggerKind } from "../automation/harness.ts";
import {
  listMissionTraces,
  listModelBenchmarks,
  listSkillProposals,
  proposeSkillImprovement,
  reviewSkillProposal,
  runModelBenchmark,
} from "../automation/observatory_and_evals.ts";
import { executeReoTool } from "../tools/execute.ts";
import { Confirmations, toolNeedsConfirmation } from "../safety/confirm.ts";
import { ExportError, exportFile } from "../reports/export.ts";
import { scrubSecrets as scrubForError } from "../brain/keystore.ts";
import { listRestorePoints, restorePoint } from "../safety/restore-points.ts";
import { mcpToolIsReadOnly, setMcpCredential, setMcpToolAccess } from "../plugins/mcp-hub.ts";
import { BUILTIN_TOOLS } from "../tools/registry.ts";
import type { DefectStatus } from "../defects/store.ts";
import { buildDailyDigest, DEFECT_STATUSES, generateDefectReportHtml, listDefects, listProductionDefects, saveDefectReportHtml, updateDefectStatus, upsertDefect } from "../defects/store.ts";
import { buildTeamsDefectPayload, listPlugins, listTeamMembers, removeTeamMember, updatePlugin, upsertTeamMember } from "../plugins/store.ts";
import type { PluginId } from "../plugins/store.ts";
import { getN8nStatus, n8nKeyStore, n8nListExecutions, n8nListWorkflows, n8nTriggerWebhook, validateN8nEndpoint } from "../plugins/n8n.ts";
import {
  composioExecuteAction,
  composioKeyStore,
  composioListActions,
  composioListConnections,
  getComposioStatus,
} from "../plugins/composio.ts";
import {
  callExternalMcpTool,
  deleteExternalMcpServer,
  listDiscoveredMcpTools,
  listExternalMcpServers,
  probeExternalMcpServer,
  upsertExternalMcpServer,
} from "../plugins/mcp-hub.ts";
import {
  askRepoLibrary,
  compareRepoBranches,
  deleteRepoLibrarySnapshot,
  getRepoLibrarySnapshot,
  listRepoLibrarySnapshots,
  scanRepoBranchToLibrary,
} from "../library/repo-library.ts";
import {
  buildNotebookLmSourcePack,
  getNotebookLmStatus,
  notebookLmKeyStore,
  syncSnapshotToNotebookLm,
  validateNotebookLmEndpoint,
} from "../plugins/notebooklm.ts";
import {
  addCustomKnowledgeProvider,
  buildRepomixAiBundle,
  configureKnowledgeProvider,
  listKnowledgeProviders,
  removeCustomKnowledgeProvider,
  removeKnowledgeProviderKey,
  syncSnapshotToKnowledgeProvider,
} from "../plugins/knowledge-providers.ts";
import type { KnowledgeAuthHeader } from "../plugins/knowledge-providers.ts";
import {
  autonomousAppMcpExplore,
  deleteAppQaSuite,
  listAppQaSuites,
  runAppMcpQaSuite,
  upsertAppQaSuite,
} from "../qa/app-mcp-qa.ts";
import type { AppQaStep } from "../qa/app-mcp-qa.ts";
import { validateApiKey } from "../brain/keystore.ts";
import { addFollowup, addTask, isItemId, listFollowups, listTasks, updateFollowup, updateTask } from "../followups/store.ts";
import { approveStepList, deleteStepList, getStepList, isStepListId, listStepLists, proposeStepList, replayStepList, saveStepList, stepsFromRun } from "../steps/store.ts";
import { digestModel, parseView, qaRunModel, renderReport } from "../reports/views.ts";
import { createBrain, describeBackends } from "../brain/select.ts";
import { effectiveBrain } from "../brain/settings.ts";
import type { CompleteFn } from "../brain/client.ts";
import type { GuardConfig } from "../types.ts";
import { answer, MAX_QUESTION_CHARS, UNTRUSTED_MARK } from "../chat/answer.ts";
import { identityReply, isGreetingOrIdentity } from "../chat/identity.ts";
import { NOTES_NEED_INDEX, openAnswer } from "../chat/open-answer.ts";
import { createProviderRoutes } from "./providers.ts";
import { runAgent } from "../chat/agent-loop.ts";
import { createPullLister } from "../prs/pulls.ts";
import { createPrRoutes } from "../prs/pr-routes.ts";
import { browserCommand, createRepoRoutes, defaultLaunch } from "../repos/routes.ts";
import type { RepoRouteDeps } from "../repos/routes.ts";
import { handleCodeReviewRoute } from "./code-review-routes.ts";
import { handleCodeQualityRoute } from "./code-quality-routes.ts";
import { handleRsiRoute } from "./rsi-routes.ts";
import { handleQaLabRoute } from "./qa-lab-routes.ts";
import { handleToolsRoute } from "./tools-routes.ts";
import { planChat } from "../chat/actions/plan.ts";
import type { Plan } from "../chat/actions/plan.ts";
import { describeGate, runAction } from "../chat/actions/run.ts";
import type { ActionContext } from "../chat/actions/run.ts";
import type { ChatCard } from "../chat/actions/chat-card.ts";
import { prepareToolCall, runToolCall } from "../chat/actions/tool-host.ts";
import { loadToolSettings } from "../chat/actions/tool-settings.ts";
import type { ToolDeps } from "../chat/actions/tool-types.ts";
import { makeToolCtx } from "../chat/actions/workspace.ts";
import { isLabRunning } from "../qa/lab/lab-run.ts";
import { createPrInsight } from "../prs/insight.ts";
import { pullDiff } from "../prs/pr-diff.ts";
import { handleLivePagesRoute } from "./live-pages-routes.ts";
import { renderLivePageDocument } from "../live-pages/store.ts";
import type { ReviewProviderDeps } from "../review/providers-hub.ts";
import { loadPrices } from "../usage/prices.ts";
import { readUsage } from "../usage/record.ts";
import { RANGES, usageReport } from "../usage/report.ts";
import type { Range } from "../usage/report.ts";
import { limitsReport } from "../usage/limits.ts";
import type { LimitsOptions } from "../usage/limits.ts";
import { parseToolLine, runToolLine } from "../tools/native/chat.ts";
import type { NativeDeps } from "../tools/native/chat.ts";
import type { AnswerDeps, AnswerResult, ChatTurn, Step } from "../chat/answer.ts";
import { recordFeedback } from "../chat/feedback.ts";
import { isChatId, maskForStorage, WITHHELD } from "../chat/store.ts";
import { addPrompt, listPrompts, removePrompt } from "../chat/prompts.ts";
import { decideRoute, lastQaResult, routeQa } from "../chat/qa-route.ts";
import { detectFullQa } from "../chat/full-qa-intent.ts";
import { askAiAboutFailure, explainFailure } from "../qa/defect-insight.ts";
import { checkTools, runSetup, SetupRefused, validateSetupNames } from "../health/tools.ts";
import type { HealthToolsDeps } from "../health/tools.ts";
import { FullQaBusy, runFullAppQa } from "../qa/full-qa.ts";
import type { FullQaDeps } from "../qa/full-qa.ts";
import { compactFullQa, fullQaSummary, getFullQaRun, listFullQaRuns } from "../qa/full-qa-store.ts";
import type { RouteMode } from "../chat/qa-route.ts";
import { COMMANDS, HeavyLock, loadCommandTable, parseSlash, runMainProcess } from "../chat/commands.ts";
import type { RunProcess } from "../chat/commands.ts";

export { MAX_BODY_BYTES };
/** Streamed command output stops after this many characters (the final result is still complete). */
export const MAX_STREAM_CHARS = 64 * 1024;
const NDJSON = "application/x-ndjson";
export const COOKIE_NAME = "guard_token";
/** The slash-menu data and the backend probe are cached this long (probing runs `claude`). */
const BACKEND_CACHE_MS = 30_000;

const ROOT_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
/** The built web app is the only UI. Files are looked up on each request, so a build made after start is picked up. */
export const DEFAULT_UI_DIR = join(ROOT_DIR, "web", "dist");
/** Source copies of the pair page's assets, used while the app is not built. */
const PUBLIC_SOURCE_DIR = join(ROOT_DIR, "web", "public");

/** The only files that are served by URL, besides the build's /assets/ folder. */
export const STATIC_FILES: Record<string, { file: string; type: string }> = {
  "/": { file: "index.html", type: "text/html; charset=utf-8" },
  "/favicon.svg": { file: "favicon.svg", type: "image/svg+xml" },
  "/favicon-16.png": { file: "favicon-16.png", type: "image/png" },
  "/favicon-32.png": { file: "favicon-32.png", type: "image/png" },
  "/favicon-48.png": { file: "favicon-48.png", type: "image/png" },
  "/favicon-256.png": { file: "favicon-256.png", type: "image/png" },
  "/apple-touch-icon.png": { file: "apple-touch-icon.png", type: "image/png" },
  "/favicon.ico": { file: "favicon.ico", type: "image/x-icon" },
  "/logo.png": { file: "logo.png", type: "image/png" },
  "/themes.css": { file: "themes.css", type: "text/css; charset=utf-8" },
  "/theme-init.js": { file: "theme-init.js", type: "text/javascript; charset=utf-8" },
  "/pair.css": { file: "pair.css", type: "text/css; charset=utf-8" },
};

export const CSP = "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'";

/** Files the "Open Guard" page may load before a browser is paired: colours and the icon only. */
const PUBLIC_FILES = new Set(["/themes.css", "/pair.css", "/favicon.svg", "/favicon-32.png", "/logo.png"]);

const PAIR_PAGE = `<!doctype html><html lang="en" data-style="noir" data-mode="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>SPIL REO</title><link rel="icon" type="image/svg+xml" href="/favicon.svg"><link rel="stylesheet" href="/themes.css"><link rel="stylesheet" href="/pair.css"></head><body><main class="pair"><img class="pair-logo" src="/favicon.svg" alt="" width="64" height="64"><h1>SPIL REO</h1><p>A Multi-Agent Quality Engineering &amp; Software Assurance Platform. Powered by SPIL Labs. Press the button to open SPIL REO here.</p><a class="pair-btn" href="/pair">Open SPIL REO</a><p class="pair-small">If the button does not work, start SPIL REO again with <code>npm run desktop</code> or <code>npm run ui</code>.</p></main></body></html>`;

/** Shown while web/dist is missing, for example during a build. It reloads by itself; no script (CSP). */
const BUILDING_PAGE = `<!doctype html><html lang="en" data-style="noir" data-mode="light"><head><meta charset="utf-8"><meta http-equiv="refresh" content="3"><meta name="viewport" content="width=device-width, initial-scale=1"><title>SPIL REO</title><link rel="icon" type="image/svg+xml" href="/favicon.svg"><link rel="stylesheet" href="/themes.css"><link rel="stylesheet" href="/pair.css"></head><body><main class="pair"><h1>SPIL REO</h1><p>The app is being built. This page reloads by itself.</p><p class="pair-small">If it stays here, run <code>npm run web:build</code>.</p></main></body></html>`;

export interface BackendInfo { wanted: string; picked: string | null; label: string; model?: string }

export interface ServerDeps {
  token: string;
  /** Tool health and setup: tests inject a fake process runner. */
  healthTools?: HealthToolsDeps;
  /** Full QA layers: tests inject a fake app connection and fake tools. */
  fullQa?: FullQaDeps;
  /** QA Lab: tests inject a fake process, app connection and learner. */
  qaLab?: import("../qa/lab/lab-run.ts").LabDeps;
  complete: CompleteFn;
  /** Opens the index; null when it does not exist. release() is called when the request is done. */
  openIndex?: () => { db: Db; release: () => void } | null;
  uiDir?: string;
  runProcess?: RunProcess;
  commandTable?: () => Promise<Set<string>>;
  backendInfo?: () => Promise<BackendInfo>;
  /** Model and API key settings: tests inject a fake environment, secret store and model call. */
  brain?: BrainRouteOptions;
  /** Network, browser and process access of the native tools: tests inject fakes. */
  native?: NativeDeps;
  /** Access used by the limits report: tests inject fakes. */
  limits?: LimitsOptions;
  /** Access used by the repo and pull request routes: tests inject fakes. */
  repos?: RepoRouteDeps;
  /** Access used by the code review provider hub: tests inject fakes. */
  codeReviewProviders?: ReviewProviderDeps;
  /** Opens a stored attachment with the OS default app: tests inject a fake. */
  openFile?: (command: string, args: string[]) => Promise<void>;
  /** Chat tools (commands, git state, web): tests inject fakes. */
  chatTools?: ToolDeps;
}

export function backendLabel(id: string | null): string {
  if (id === "antigravity-cli") return "Antigravity plan";
  if (id === "claude-cli") return "Claude plan";
  if (id === "anthropic-api") return "API key";
  if (id === "opencode-cli") return "OpenCode";
  const provider = findProvider(id ?? "");
  if (provider) return provider.label;
  return "No model";
}

async function defaultBackendInfo(cfg: GuardConfig): Promise<BackendInfo> {
  const eff = effectiveBrain(cfg);
  const d = await describeBackends(cfg);
  const model = isModelBackend(d.picked) ? eff.models[d.picked].id : undefined;
  const base = backendLabel(d.picked);
  return { wanted: d.wanted, picked: d.picked, label: model ? `${base} (${model})` : base, ...(model ? { model } : {}) };
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function cookieValue(header: string | undefined, name: string): string | null {
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

export function newToken(): string {
  return randomBytes(24).toString("hex");
}

export function createGuardServer(cfg: GuardConfig, deps: ServerDeps): Server {
  const uiDir = deps.uiDir ?? DEFAULT_UI_DIR;
  const store = new ChatStore(cfg.dataDir);
  const attachments = new AttachmentStore(cfg.dataDir);
  const attachmentRoutes = createAttachmentRoutes({ chats: store, files: attachments, launch: deps.openFile ?? defaultLaunch });
  // Approval cards (generic Approve/Decline) and background missions live in memory for this engine run.
  const approvals = new ApprovalHub();
  const missions = new MissionManager();
  const withApprovals = (m: MissionView): MissionView & { approvals: ApprovalCard[] } => ({ ...m, approvals: m.status === "running" ? approvals.list(m.chatId).filter((c) => c.state === "pending") : [] });
  // One lazily opened index handle for the one project.
  let cached: { file: string; db: Db } | null = null;
  const openIndex = (): { db: Db; release: () => void } | null => {
    if (deps.openIndex) return deps.openIndex();
    const file = dbPath(cfg);
    if (!existsSync(file)) return null;
    if (!cached || cached.file !== file) {
      cached?.db.close();
      cached = { file, db: openDb(file) };
    }
    return { db: cached.db, release: () => {} };
  };
  const repoRoutes = createRepoRoutes(deps.repos);
  const prRoutes = createPrRoutes(deps.repos?.pulls, cfg.root);
  const listPullsForAgent = createPullLister(deps.repos?.pulls);
  const prInsight = createPrInsight(deps.repos?.pulls, cfg.root);
  const providerRoutes = createProviderRoutes();
  const lock = new HeavyLock();
  const confirmations = new Confirmations();
  /**
   * True when the owner has just confirmed exactly this action. Otherwise it answers 409 with a one-time token and
   * what would be sent where, and the caller must stop. Text that looks like a secret is never offered at all.
   */
  const confirmGate = (res: ServerResponse, body: Record<string, unknown>, a: { action: string; what: string; where: string; sends: unknown }): boolean => {
    const { confirmToken, ...rest } = body;
    const bound = { body: rest, where: a.where, sends: a.sends };
    if (confirmations.consume(confirmToken, a.action, bound)) return true;
    const shown = maskOutgoingForConfirm(JSON.stringify(a.sends, null, 2) ?? "");
    if (!shown.ok) throw new HttpError(400, `Not sent: it looks like it holds a secret (${shown.blocked.map((b) => b.kind).join(", ")}).`);
    sendJson(res, 409, {
      error: "Confirm this action first.",
      confirm: { token: confirmations.issue(a.action, bound), what: a.what, where: maskForStorage(a.where), sends: shown.text.slice(0, 4000) },
    });
    return false;
  };
  // Schedules run only while this server runs.
  const scheduler = new Scheduler({ dataDir: cfg.dataDir, cwd: cfg.root, lock });
  const liveQa = new LiveSessionController();
  const runProcess = deps.runProcess ?? runMainProcess;
  const commandTable = deps.commandTable ?? loadCommandTable;
  const backendInfo = deps.backendInfo ?? (() => defaultBackendInfo(cfg));
  let backendCache: { at: number; value: BackendInfo } | null = null;
  const withIndex = async <T>(fn: (db: Db) => Promise<T> | T): Promise<T | null> => {
    const h = openIndex();
    if (!h) return null;
    try {
      return await fn(h.db);
    } finally {
      h.release();
    }
  };

  // What this server session changed, so Undo can put a note back. Memory only; text of notes stays here.
  const changed = new Map<string, StatusSnapshot>(); // key: note id
  const MAX_UNDO = 100;
  const reindex = async (): Promise<void> => {
    await withIndex((db) => indexVault(db, cfg.vaultDir));
  };

  const json = sendJson;

  const wantsNdjson = (req: IncomingMessage): boolean => (req.headers.accept ?? "").includes(NDJSON);
  /** Starts a newline-delimited JSON reply; each event is flushed as it is written. */
  const startStream = (res: ServerResponse): ((ev: unknown) => void) => {
    res.writeHead(200, { "Content-Type": NDJSON + "; charset=utf-8", "X-Accel-Buffering": "no" });
    res.flushHeaders();
    return (ev) => {
      if (!res.writableEnded && !res.destroyed) res.write(JSON.stringify(ev) + "\n");
    };
  };

  async function cachedBackend(): Promise<BackendInfo> {
    if (backendCache && Date.now() - backendCache.at < BACKEND_CACHE_MS) return backendCache.value;
    const value = await backendInfo();
    backendCache = { at: Date.now(), value };
    return value;
  }

  async function api(req: IncomingMessage, res: ServerResponse, path: string, method: string): Promise<void> {
    // Model and key settings are machine-wide. A stray `dept` parameter from an older page is ignored.
    if (await handleBrainRoute({ req, res, path, method, cfg, ...(deps.brain ? { options: deps.brain } : {}) })) {
      if (method !== "GET") {
        backendCache = null;
        providerRoutes.forget();
      }
      return;
    }
    if (await providerRoutes.handle({ req, res, path, method, cfg, options: deps.brain ?? {} })) {
      if (method !== "GET") backendCache = null;
      return;
    }
    const dcfg = cfg;
    if (await repoRoutes({ req, res, path, method, cfg, complete: deps.complete, openIndex })) return;
    if (
      await prRoutes({
        req,
        res,
        path,
        method,
        cfg,
        complete: deps.complete,
        backendInfo: cachedBackend,
        confirmGate: (body, a) => confirmGate(res, body, a),
      })
    ) {
      return;
    }
    if (await handleCodeQualityRoute({ req, res, path, method, cfg, lock, confirmGate })) return;
    if (
      await handleCodeReviewRoute({
        req,
        res,
        path,
        method,
        cfg,
        complete: deps.complete,
        openIndex,
        confirmGate,
        ...(deps.codeReviewProviders ? { providers: deps.codeReviewProviders } : {}),
      })
    ) {
      return;
    }
    if (await handleRsiRoute({ req, res, path, method, cfg })) return;
    if (await handleQaLabRoute({ req, res, path, method, cfg, lock, confirmGate, deps: deps.qaLab })) return;
    if (await handleToolsRoute({ req, res, path, method, cfg })) return;
    if (await handleLivePagesRoute({ req, res, path, method, cfg })) return;
    // Cheap liveness answer for the app's connection check: no index, files or model.
    if (path === "/api/ping" && method === "GET") return json(res, 200, { ok: true });
    if (path === "/api/health/tools" && method === "GET") {
      const recheck = new URL(req.url ?? "/", "http://x").searchParams.get("recheck") === "1";
      return json(res, 200, await checkTools(dcfg, deps.healthTools ?? {}, recheck));
    }
    // Setup runs only from the owner's click in the app. Names must be in the catalog; the script runs with an argument list.
    if (path === "/api/health/setup" && method === "POST") {
      const body = await readJson(req);
      let names: string[];
      try { names = validateSetupNames(body["tools"], deps.healthTools?.scriptsDir); } catch (e) { throw new HttpError(400, e instanceof SetupRefused ? e.message : "Bad request."); }
      const live = startStream(res);
      const ac = new AbortController();
      res.on("close", () => { if (!res.writableEnded) ac.abort(); });
      try {
        await runSetup(dcfg, names, live, ac.signal, deps.healthTools ?? {});
      } catch (e) {
        live({ type: "error", message: e instanceof SetupRefused ? e.message : "The setup could not finish." });
      }
      return void res.end();
    }
    if (path === "/api/health" && method === "GET") return json(res, 200, await runHealth(dcfg, deps.brain ? { brain: deps.brain } : {}));
    if (path === "/api/usage" && method === "GET") {
      const range = new URL(req.url ?? "/", "http://x").searchParams.get("range") ?? "7d";
      if (!(RANGES as readonly string[]).includes(range)) throw new HttpError(400, `Use range: ${RANGES.join(", ")}.`);
      return json(res, 200, usageReport(readUsage(dcfg.dataDir), range as Range, loadPrices(dcfg.root)));
    }
    if (path === "/api/usage/limits" && method === "GET") {
      const refresh = new URL(req.url ?? "/", "http://x").searchParams.get("refresh") === "1";
      return json(res, 200, await limitsReport(dcfg, { ...(deps.limits ?? { probeClis: true }), ...(refresh ? { refresh: true } : {}) }));
    }
    if (path === "/api/status" && method === "GET") {
      const index = await withIndex((db) => {
        const rows = db.prepare("SELECT kind, COUNT(*) AS n FROM docs GROUP BY kind").all() as { kind: string; n: number }[];
        const counts: Record<string, number> = {};
        for (const r of rows) counts[r.kind] = r.n;
        return counts;
      });
      const { notes, problems } = loadVault(dcfg.vaultDir);
      return json(res, 200, {
        index: index ?? null,
        vault: { notes: notes.length, problems: problems.length },
        backend: await cachedBackend().catch(() => ({ wanted: "auto", picked: null, label: "No model" })),
        running: lock.running,
        productName: PRODUCT_NAME,
        version: appVersion(),
      });
    }

    if (path === "/api/project" && method === "GET") {
      const h = openIndex();
      try {
        return json(res, 200, projectSummary(dcfg, h?.db ?? null));
      } finally {
        h?.release();
      }
    }

    if (path === "/api/overview" && method === "GET") {
      const h = openIndex();
      try {
        return json(res, 200, buildOverview(dcfg, h?.db ?? null));
      } finally {
        h?.release();
      }
    }

    // Quick search over notes, commits and files for the top bar. Read-only, internal_dev audience.
    if (path === "/api/search" && method === "GET") {
      const q = (new URL(req.url ?? "/", "http://x").searchParams.get("q") ?? "").slice(0, 200);
      const hits = await withIndex((db) => search(db, q, { audience: "internal_dev", limit: 8 }));
      return json(res, 200, { hits: (hits ?? []).map((x) => ({ kind: x.kind, ref: x.ref, title: x.title, status: x.status ?? null })) });
    }

    if (path === "/api/suggestions" && method === "GET") return json(res, 200, { suggestions: suggestions(dcfg) });

    if (path === "/api/commands" && method === "GET") {
      const table = await commandTable();
      return json(res, 200, {
        commands: COMMANDS.map((c) => ({ name: c.name, usage: c.usage, help: c.help, heavy: c.heavy, available: !c.requires || table.has(c.requires) })),
        running: lock.running,
      });
    }

    if (path === "/api/doc" && method === "GET") {
      const ref = new URL(req.url ?? "/", "http://x").searchParams.get("ref") ?? "";
      if (!ref || ref.length > 500) throw new HttpError(400, "Missing ref.");
      const doc = await withIndex((db) => getDoc(db, ref, "internal_dev"));
      if (!doc) throw new HttpError(404, "Not found.");
      return json(res, 200, doc);
    }

    if (await attachmentRoutes(req, res, path, method)) return;
    if (path === "/api/chats" && method === "GET") return json(res, 200, { chats: store.list() });
    if (path === "/api/chats" && method === "POST") return json(res, 201, store.create());
    if (path === "/api/chats/search" && method === "GET") {
      return json(res, 200, { hits: store.search(new URL(req.url ?? "/", "http://x").searchParams.get("q") ?? "") });
    }

    // Saved prompts for the chat box. Text with a detected secret is refused, never stored.
    // Schedules: plain words are checked first (preview), then saved. Read-only commands only, no model.
    if (path === "/api/schedules" && method === "GET") {
      return json(res, 200, {
        schedules: scheduler.list(), tasks: SCHEDULE_TASKS.map((t) => t.names[0]),
        limits: { timeLimitMin: DEFAULT_TIME_LIMIT_MIN, maxTimeLimitMin: MAX_TIME_LIMIT_MIN, outputCap: DEFAULT_OUTPUT_CAP, maxOutputCap: MAX_OUTPUT_CAP, concurrent: MAX_CONCURRENT_SCHEDULE_RUNS },
      });
    }
    if ((path === "/api/schedules" || path === "/api/schedules/preview") && method === "POST") {
      const body = await readJson(req);
      const phrase = typeof body["phrase"] === "string" ? body["phrase"].slice(0, 200) : "";
      if (path === "/api/schedules/preview") {
        const p = parseSchedule(phrase);
        if (!p.ok) throw new HttpError(400, p.error);
        return json(res, 200, { summary: p.summary, nextRun: nextRun(p.when, new Date()).toISOString() });
      }
      const r = scheduler.add(phrase, { timeLimitMin: body["timeLimitMin"], outputCap: body["outputCap"] });
      if (!r.ok) throw new HttpError(400, r.error);
      return json(res, 201, { schedule: r.schedule });
    }
    const scheduleMatch = /^\/api\/schedules\/([a-f0-9]{16})$/.exec(path);
    if (scheduleMatch && method === "PATCH") {
      const body = await readJson(req);
      if (typeof body["paused"] !== "boolean") throw new HttpError(400, "Send paused: true or false.");
      const s = scheduler.setPaused(scheduleMatch[1] as string, body["paused"]);
      if (!s) throw new HttpError(404, "No such schedule.");
      return json(res, 200, { schedule: s });
    }
    if (scheduleMatch && method === "DELETE") {
      if (!scheduler.remove(scheduleMatch[1] as string)) throw new HttpError(404, "No such schedule.");
      return json(res, 200, { deleted: true });
    }

    // Requests the owner keeps repeating, counted here with no model. A suggestion only: nothing is saved by this.
    if (path === "/api/suggestions/repeats" && method === "GET") return json(res, 200, { repeats: repeatedRequests(store, listPrompts(dcfg.dataDir).map((p) => p.text)) });
    if (path === "/api/prompts" && method === "GET") return json(res, 200, { prompts: listPrompts(dcfg.dataDir) });
    if (path === "/api/prompts" && method === "POST") {
      const body = await readJson(req);
      const r = addPrompt(dcfg.dataDir, typeof body["name"] === "string" ? body["name"] : "", typeof body["text"] === "string" ? body["text"] : "");
      if (!r.ok) throw new HttpError(400, r.error);
      return json(res, 201, { prompt: r.prompt });
    }
    const promptMatch = /^\/api\/prompts\/([a-f0-9]{16})$/.exec(path);
    if (promptMatch && method === "DELETE") {
      if (!removePrompt(dcfg.dataDir, promptMatch[1] as string)) throw new HttpError(404, "No such prompt.");
      return json(res, 200, { deleted: true });
    }

    // Memory: facts the owner asked REO to remember. Per machine, capped, anything the masker flags is refused.
    if (path === "/api/memory" && method === "GET") return json(res, 200, { entries: listUserMemory(dcfg.dataDir), max: MAX_MEMORIES, maxChars: MAX_MEMORY_CHARS });
    if (path === "/api/memory" && method === "POST") {
      const body = await readJson(req);
      const r = addUserMemory(dcfg.dataDir, typeof body["text"] === "string" ? body["text"] : "", new Date(), { allowSimilar: body["allowSimilar"] === true });
      if (!r.ok && r.similar) return json(res, 409, { error: r.error, similar: r.similar });
      if (!r.ok) throw new HttpError(400, r.error);
      return json(res, 201, { entry: r.entry });
    }
    const memoryMatch = /^\/api\/memory\/([a-f0-9]{16})$/.exec(path);
    if (memoryMatch && isMemoryId(memoryMatch[1] as string)) {
      if (method === "PATCH") {
        const body = await readJson(req);
        const r = updateUserMemory(dcfg.dataDir, memoryMatch[1] as string, typeof body["text"] === "string" ? body["text"] : "");
        if (!r) throw new HttpError(404, "No such memory.");
        if (!r.ok) throw new HttpError(400, r.error);
        return json(res, 200, { entry: r.entry });
      }
      if (method === "DELETE") {
        if (!removeUserMemory(dcfg.dataDir, memoryMatch[1] as string)) throw new HttpError(404, "No such memory.");
        return json(res, 200, { deleted: true });
      }
    }

    // The visible to-do list of a chat (kept by agent mode; the owner may also clear it).
    const todoMatch = /^\/api\/chats\/([a-f0-9]{16})\/todos$/.exec(path);
    if (todoMatch) {
      const cid = todoMatch[1] as string;
      if (!store.get(cid)) throw new HttpError(404, "No such chat.");
      if (method === "GET") return json(res, 200, { items: listTodos(dcfg.dataDir, cid) });
      if (method === "PUT") {
        const r = setTodos(dcfg.dataDir, cid, (await readJson(req))["items"]);
        if (!r.ok) throw new HttpError(400, r.error);
        return json(res, 200, { items: r.items });
      }
    }

    // Approval cards: the owner's answer to an action outside REO's own data.
    if (path === "/api/approvals" && method === "GET") {
      const chat = new URL(req.url ?? "/", "http://x").searchParams.get("chat");
      return json(res, 200, { approvals: approvals.list(chat && isChatId(chat) ? chat : undefined) });
    }
    const approvalMatch = /^\/api\/approvals\/([a-f0-9]{16})$/.exec(path);
    if (approvalMatch && method === "POST") {
      const body = await readJson(req);
      if (typeof body["approve"] !== "boolean") throw new HttpError(400, "Send approve: true or false.");
      const card = await approvals.decide(approvalMatch[1] as string, body["approve"]);
      if (!card) throw new HttpError(404, "That card is not waiting any more.");
      return json(res, 200, { approval: card });
    }

    // Background missions: list, look, cancel. Starting one is POST /api/chats/:id/ask with {"mission": true}.
    if (path === "/api/missions" && method === "GET") {
      const chat = new URL(req.url ?? "/", "http://x").searchParams.get("chat");
      return json(res, 200, { missions: missions.list(chat && isChatId(chat) ? chat : undefined).map(withApprovals), maxRunning: MAX_MISSIONS_RUNNING });
    }
    const missionMatch = /^\/api\/missions\/([a-f0-9]{16})(\/cancel)?$/.exec(path);
    if (missionMatch) {
      const mid = missionMatch[1] as string;
      if (!missionMatch[2] && method === "GET") {
        const v = missions.get(mid);
        if (!v) throw new HttpError(404, "No such mission.");
        return json(res, 200, { mission: withApprovals(v) });
      }
      if (missionMatch[2] && method === "POST") {
        const v = missions.cancel(mid);
        if (!v) throw new HttpError(404, "No such mission.");
        return json(res, 200, { mission: withApprovals(v) });
      }
    }

    const m = /^\/api\/chats\/([^/]+)(\/ask)?$/.exec(path);
    if (m) {
      const id = m[1] as string;
      if (!isChatId(id)) throw new HttpError(404, "No such chat.");
      if (!m[2] && method === "GET") {
        const c = store.get(id);
        if (!c) throw new HttpError(404, "No such chat.");
        return json(res, 200, c);
      }
      if (!m[2] && method === "PATCH") {
        const body = await readJson(req);
        const title = typeof body["title"] === "string" ? body["title"].trim() : undefined;
        const pinned = typeof body["pinned"] === "boolean" ? body["pinned"] : undefined;
        if (title === undefined && pinned === undefined) throw new HttpError(400, "Send a title or pinned.");
        if (title === "") throw new HttpError(400, "Type a name.");
        if (title !== undefined && maskForStorage(title) === WITHHELD) {
          throw new HttpError(400, "That name looks like it holds a secret, so it was not saved.");
        }
        const c = store.update(id, { ...(title !== undefined ? { title } : {}), ...(pinned !== undefined ? { pinned } : {}) });
        if (!c) throw new HttpError(404, "No such chat.");
        return json(res, 200, c);
      }
      if (!m[2] && method === "DELETE") {
        if (!store.delete(id)) throw new HttpError(404, "No such chat.");
        attachments.removeChat(id);
        return json(res, 200, { deleted: true });
      }
      if (m[2] && method === "POST") {
        const body = await readJson(req);
        const question = typeof body["question"] === "string" ? body["question"].trim() : "";
        const rawIds = Array.isArray(body["attachments"]) ? (body["attachments"] as unknown[]) : [];
        const attIds = [...new Set(rawIds.filter((v): v is string => typeof v === "string" && isAttachmentId(v)))];
        if (rawIds.length > MAX_FILES_PER_MESSAGE || attIds.length !== rawIds.length) throw new HttpError(400, `Attach up to ${MAX_FILES_PER_MESSAGE} files.`);
        if (!question && attIds.length === 0) throw new HttpError(400, "Type a question.");
        if (question.length > MAX_QUESTION_CHARS) throw new HttpError(400, "That question is too long.");
        const chat = store.get(id);
        if (!chat) throw new HttpError(404, "No such chat.");
        const currentMeta = attIds.map((a) => attachments.meta(id, a));
        if (currentMeta.some((a) => a === null)) throw new HttpError(400, "A file is missing. Attach it again.");
        const sentFiles = currentMeta.filter((a): a is NonNullable<typeof a> => a !== null);
        const history: ChatTurn[] = chat.messages.flatMap((x, i) => {
          if (x.error) return [];
          const asked = chat.messages[i - 1];
          const fromTool = x.role === "assistant" && asked?.role === "user" && parseToolLine(asked.text) !== null;
          const files = x.attachments?.length ? `[Attached: ${x.attachments.map((a) => a.name).join(", ")}]${x.text ? " " : ""}` : "";
          return [{ role: x.role, text: fromTool ? `${UNTRUSTED_MARK} ${x.text}` : files + x.text }];
        });
        // Files from earlier messages stay usable in follow-ups, newest first, within the prompt budget.
        const loaded = (a: { id: string; name: string; kind: string; status: string; note?: string }) => ({
          name: a.name, kind: a.kind, status: a.status, ...(a.note ? { note: a.note } : {}), text: attachments.text(id, a.id),
        });
        const earlierFiles = chat.messages.slice().reverse().flatMap((x) => (x.attachments ?? []).slice().reverse())
          .filter((a) => !attIds.includes(a.id) && a.status !== "blocked").slice(0, MAX_FILES_PER_MESSAGE).map(loaded);
        const attachmentInput: AttachmentsInput | undefined = sentFiles.length || earlierFiles.length ? { current: sentFiles.map(loaded), earlier: earlierFiles } : undefined;
        const hasFiles = sentFiles.length > 0;
        // Chat actions (docs/adr/004-chat-actions.md): REO's own rules decide what the message is (question, instruction, follow-up,
        // correction) BEFORE anything is stored or started. A question or a correction never starts work; a confirmed proposal
        // is gated by confirmGate here, so a refused or unconfirmed request leaves no trace in the chat file.
        const mayPlan = !hasFiles && body["mode"] !== "ask" && body["mission"] !== true && body["runJourneys"] !== true && parseToolLine(question) === null;
        const preCtrl = new AbortController();
        res.on("close", () => { if (!res.writableEnded) preCtrl.abort(); });
        const toolSettings = loadToolSettings(dcfg.dataDir);
        const mkToolCtx = (userText: string, confirmed = false, extra: { signal?: AbortSignal; onProgress?: (c: ChatCard) => void } = {}) => makeToolCtx(dcfg, {
          chatId: id, settings: toolSettings, confirmed, userText, ...(extra.signal ? { signal: extra.signal } : {}), ...(extra.onProgress ? { onProgress: extra.onProgress } : {}),
          deps: { ...(deps.native ? { native: deps.native } : {}), ...(deps.chatTools ?? {}), openIndex: deps.chatTools?.openIndex ?? openIndex },
        });
        const mkActionCtx = (confirmed: boolean, extra: { signal?: AbortSignal; emit?: (c: ChatCard) => void } = {}): ActionContext => ({
          cfg: dcfg, settings: toolSettings, chatId: id, lock, labDeps: deps.qaLab, healthDeps: deps.healthTools, signal: extra.signal, emit: extra.emit,
          pulls: {
            list: () => listPullsForAgent(dcfg, "open", false),
            explain: async (repoId, n) => ({ summary: (await prInsight.explainPreview(dcfg, repoId, n)).summary }),
            diff: (repoId, n) => pullDiff(dcfg, repoId, n, false, deps.repos?.pulls ?? {}),
          },
          toolCtx: (c) => mkToolCtx(question, c || confirmed, { ...(extra.signal ? { signal: extra.signal } : {}), ...(extra.emit ? { onProgress: extra.emit } : {}) }),
        });
        let actionPlan: Plan = { type: "pass", reason: "not planned" };
        if (mayPlan) {
          const lastBot = [...chat.messages].reverse().find((x) => x.role === "assistant");
          actionPlan = await planChat({
            message: question, history, cfg: dcfg, settings: toolSettings, lastCard: (lastBot?.card as ChatCard | undefined) ?? null, labRunning: isLabRunning(),
            complete: (r) => deps.complete({ ...r, sessionId: id, signal: r.signal ?? preCtrl.signal }), toolCtx: (t) => mkToolCtx(t),
          });
          if (actionPlan.type === "confirmed") {
            const gate = await describeGate(actionPlan.actionId, actionPlan.inputs, mkActionCtx(false));
            if (gate && "refused" in gate) actionPlan = { type: "answer", text: `I did not start it: ${gate.refused}` };
            else if (gate && !confirmGate(res, body, { action: `chat:${actionPlan.actionId}`, what: gate.what, where: gate.where, sends: gate.sends })) return;
          }
        }
        store.append(id, { role: "user", text: question, ...(hasFiles ? { attachments: sentFiles } : {}) });
        const notesOnly = body["notesOnly"] === true;
        const streaming = wantsNdjson(req);
        const trace: Step[] = [];
        let live: ((ev: unknown) => void) | null = null;
        if (streaming) live = startStream(res);
        // The client closing the request (the Stop button) aborts the model call in flight.
        const ctrl = new AbortController();
        res.on("close", () => { if (!res.writableEnded) ctrl.abort(); });
        // Names the chat on every model call, for the usage record.
        const complete: CompleteFn = (r) => deps.complete({ ...r, sessionId: id, signal: r.signal ?? ctrl.signal });
        // Answer text is streamed as NDJSON "delta" events when the client asked for a stream.
        const onText = live ? (t: string): void => live?.({ type: "delta", text: t }) : undefined;
        const toolLine = hasFiles ? null : parseToolLine(question);
        const greeting = !hasFiles && !toolLine && body["mode"] !== "qa" && isGreetingOrIdentity(question);
        const info = toolLine ? null : await cachedBackend().catch(() => null);
        const backend = info?.label ?? "the model";
        const onStep = (step: Step): void => {
          const i = trace.findIndex((t) => t.id === step.id);
          if (i >= 0) trace[i] = step; else trace.push(step);
          live?.({ type: "step", step });
        };
        // "Do full QA on <app>": an explicit request, routed by plain rules before any model or the diff-based QA agent.
        // The engine drives the run; no model is given a click tool (docs/adr/002-full-qa-real-clicks.md).
        // It starts only from a confirmed proposal (the planner above); a plain message never starts it.
        const fullQa = actionPlan.type === "confirmed" && actionPlan.actionId === "fullqa.run" ? { app: String(actionPlan.inputs["app"] ?? "") } : null;
        if (fullQa) {
          const finish = (text: string, ok: boolean, result?: unknown): void => {
            const stored = store.append(id, { role: "assistant", text, sources: [], trace, ...(result ? { fullQa: result } : {}), ...(ok ? {} : { error: true }) });
            if (live) {
              live({ type: "agent", agent: "qa", label: "Full QA", state: ok ? "done" : "error" });
              live(ok ? { type: "answer", text, sources: [], chat: stored } : { type: "error", message: text, kind: "qa", chat: stored });
              return void res.end();
            }
            return json(res, 200, { ok, text, sources: [], agent: "full-qa", trace, ...(result ? { fullQa: result } : {}), chat: stored });
          };
          if (!lock.tryAcquire("full-qa")) return finish(`/${lock.running ?? "another heavy job"} is still running. Wait for it to finish, then ask again.`, false);
          live?.({ type: "agent", agent: "qa", label: "Full QA", state: "started" });
          let text: string;
          let ok = true;
          let result: unknown;
          try {
            const run = await runFullAppQa(dcfg, {
              app: fullQa.app, signal: ctrl.signal,
              onProgress: (event) => live?.({ type: "fullqa", event: event.kind === "done" ? { kind: "done", result: compactFullQa(event.result) } : event }),
            }, deps.fullQa ?? {});
            result = compactFullQa(run);
            text = fullQaSummary(run);
          } catch (e) {
            ok = false;
            text = e instanceof FullQaBusy ? e.message : `Full QA could not finish: ${((e as Error).message ?? "unknown error").split("\n")[0]}`;
          } finally {
            lock.release();
          }
          return finish(text, ok, result);
        }
        // The other chat actions: an answer, a proposal, a read, or a confirmed run with live progress and a result card.
        if (actionPlan.type !== "pass") {
          const plan = actionPlan;
          const finishAction = (text: string, card?: ChatCard, o: { error?: boolean; options?: { id: string; label: string; value: string }[] } = {}): void => {
            const needsInput = o.options?.length ? { question: "Choose one", options: o.options } : undefined;
            const stored = store.append(id, { role: "assistant", text, sources: [], trace, ...(card ? { card } : {}), ...(needsInput ? { needsInput } : {}), ...(o.error ? { error: true } : {}) });
            if (live) {
              live(o.error ? { type: "error", message: text, kind: "action", chat: stored } : { type: "answer", text, sources: [], ...(card ? { card } : {}), ...(needsInput ? { needsInput } : {}), chat: stored });
              return void res.end();
            }
            return json(res, 200, { ok: !o.error, text, sources: [], agent: "action", ...(card ? { card } : {}), ...(needsInput ? { needsInput } : {}), chat: stored });
          };
          if (plan.type === "answer") return finishAction(plan.text, plan.card, plan.options ? { options: plan.options } : {});
          if (plan.type === "propose") return finishAction(plan.text, plan.card);
          if (plan.type === "run" || plan.type === "confirmed") {
            live?.({ type: "agent", agent: "action", label: "Working on it", state: "started" });
            const r = await runAction(plan.actionId, plan.inputs, mkActionCtx(plan.type === "confirmed", { signal: ctrl.signal, ...(live ? { emit: (card: ChatCard) => live?.({ type: "card", card }) } : {}) }), { confirmed: plan.type === "confirmed" });
            live?.({ type: "agent", agent: "action", label: "Working on it", state: r.error ? "error" : "done" });
            return finishAction(r.text, r.card, r.error ? { error: true } : {});
          }
        }
        // QA requests go to the QA sub-agent (deterministic routing, no model call to decide).
        const modeIn = body["mode"] === "qa" || body["mode"] === "ask" ? (body["mode"] as RouteMode) : undefined;
        const runJourneys = body["runJourneys"] === true;
        const reply = (result: AnswerResult): void => {
          if (result.ok && result.trail) proposeStepList(dcfg.dataDir, maskForStorage(question), result.trail);
          const updated = store.append(id, { role: "assistant", text: result.text, sources: result.sources, trace, ...(result.created?.length ? { created: result.created } : {}), ...(result.needsInput ? { needsInput: result.needsInput } : {}), ...(result.ok ? {} : { error: true }) });
          if (live) {
            live(result.ok ? { type: "answer", text: result.text, sources: result.sources, ...(result.created?.length ? { created: result.created } : {}), ...(result.needsInput ? { needsInput: result.needsInput } : {}), chat: updated } : { type: "error", message: result.text, kind: result.error ?? null, chat: updated });
            return void res.end();
          }
          return json(res, 200, { ...result, chat: updated });
        };
        // A typed tool line runs the tool and shows its result: no model and no index.
        if (toolLine) return reply(await runToolLine(dcfg, toolLine, deps.native ?? {}, onStep));
        if (greeting) return reply({ ok: true, text: identityReply(info), sources: [] });
        // "remember ..." is handled here, with no model call: it stores a short fact in this machine's memory.
        const toRemember = !hasFiles && !toolLine && body["mission"] !== true ? parseRemember(question) : null;
        if (toRemember !== null) {
          const r = addUserMemory(dcfg.dataDir, toRemember);
          return reply(r.ok
            ? { ok: true, text: `Remembered: ${r.entry.text}\nYou can edit or delete it in Settings > Memory.`, sources: [] }
            : { ok: true, text: r.error, sources: [] });
        }
        if (!hasFiles && decideRoute(question, history, { mode: modeIn, runJourneys }).intent === "qa") {
          live?.({ type: "agent", agent: "qa", label: "QA agent", state: "started" });
          const h = openIndex();
          let out;
          try {
            out = await routeQa(
              { cfg: dcfg, db: h?.db ?? null, complete, backend, onStep: (s) => onStep(s) },
              { message: question, history, runJourneys, lastQa: lastQaResult(chat.messages) },
            );
          } finally {
            h?.release();
          }
          const qa = out.kind === "result" ? out.result : undefined;
          const needsInput = out.kind === "needs-input" ? { question: out.question, options: out.options } : undefined;
          const stored = store.append(id, { role: "assistant", text: out.text, sources: [], trace, ...(qa ? { qa } : {}), ...(needsInput ? { needsInput } : {}), ...(out.ok ? {} : { error: true }) });
          if (live) {
            live({ type: "agent", agent: "qa", label: "QA agent", state: out.ok ? "done" : "error" });
            if (out.kind === "result") live({ type: "qa", result: out.result });
            if (out.kind === "needs-input") live({ type: "needs-input", question: out.question, options: out.options });
            live(out.ok ? { type: "answer", text: out.text, sources: [], chat: stored } : { type: "error", message: out.text, kind: out.kind === "blocked" ? "blocked" : "qa", chat: stored });
            return void res.end();
          }
          return json(res, 200, { ok: out.ok, text: out.text, sources: [], agent: "qa", trace, ...(qa ? { qa } : {}), ...(needsInput ? { needsInput } : {}), ...(out.ok ? {} : { error: out.kind === "blocked" ? "blocked" : "qa" }), chat: stored });
        }
        const useWeb = body["webSearch"] === true && !notesOnly;
        // Agent mode (default on): the model may ask REO to run tools (read-only, creating REO's own items, approval cards). Off with {"agent": false}; never with Notes only.
        const agentOn = body["agent"] !== false && !notesOnly;
        const memory = notesOnly ? "" : memoryBlock(dcfg.dataDir);
        // A picked skill: only its id comes from the client (roles/skills.ts). Agent mode only.
        let skill = "";
        if (agentOn && typeof body["skill"] === "string" && body["skill"]) {
          const picked = pickedSkillPrompt(dcfg.root, body["skill"], generatedSkillsDir(dcfg.dataDir));
          skill = picked.prompt;
          if (picked.note) onStep({ id: "a0", kind: "context", status: "error", label: picked.note });
        }
        const toolSet = pickToolSet(question);
        /** The files of this chat the model may ask to open (never one that looked like a secret). */
        const chatFiles = () => {
          const all = [...chat.messages.flatMap((x) => x.attachments ?? []), ...sentFiles];
          const seen = new Set<string>();
          return all.filter((a) => a.status !== "blocked" && !seen.has(a.id) && seen.add(a.id)).map((a) => ({
            id: a.id, name: a.name,
            open: async (): Promise<void> => {
              const f = attachments.file(id, a.id);
              if (!f || !canOpen(f.ext)) throw new Error("REO does not open this kind of file for you.");
              const cmd = fileOpenCommand(f.path);
              await (deps.openFile ?? defaultLaunch)(cmd.command, cmd.args);
            },
          }));
        };
        /** What a run may do beyond reading: create items, and ask the owner to approve an action. */
        const agentExtras = (c: { signal: AbortSignal; creations: CreationLog; onCard?: (card: ApprovalCard) => void; maxLoopMs?: number; canAsk: boolean }) => ({
          chatId: id,
          creations: c.creations,
          ...(c.maxLoopMs ? { maxLoopMs: c.maxLoopMs } : {}),
          // Approval tools exist only when someone can see the card: a live stream, or a mission (shown by polling).
          ...(c.canAsk ? { actions: {
            approve: (r: { kind: "open_attachment" | "open_link" | "tool_action"; title: string; detail: string; run: () => Promise<string> }) =>
              approvals.request({ ...r, chatId: id, signal: c.signal, ...(c.onCard ? { onCard: c.onCard, onDecided: c.onCard } : {}) }),
            attachments: chatFiles,
            // REO's workspace tools for use_tool. A call that must be confirmed runs only inside the approval card above.
            hostTool: {
              prepare: async (tool: string, targs: Record<string, unknown>) => {
                const p = await prepareToolCall(tool, { ...targs, fromModel: true }, mkToolCtx(question));
                if (!p.ok) return p;
                const pv = p.preview;
                const sends = (pv?.sends ?? {}) as Record<string, unknown>;
                const text = typeof sends["command"] === "string" ? String(sends["command"]) : typeof sends["script"] === "string" ? String(sends["script"]) : "";
                const detail = [pv?.what ?? p.tool.description, pv ? `Where: ${pv.where}` : "", text ? `Command: ${text}` : "", pv?.diff ? `Change:\n${pv.diff}` : ""].filter(Boolean).join("\n");
                return { ok: true as const, needsConfirm: p.needsConfirm, title: p.tool.title, detail, changes: p.tool.risk === "changes-data" };
              },
              run: (tool: string, targs: Record<string, unknown>, confirmed: boolean) => runToolCall(tool, { ...targs, fromModel: true }, mkToolCtx(question, confirmed, { signal: c.signal })),
            },
            openLink: async (url: string): Promise<void> => {
              const cmd = browserCommand(url);
              await (deps.repos?.launch ?? defaultLaunch)(cmd.command, cmd.args);
            },
          } } : {}),
        });
        interface RunParts {
          complete: CompleteFn; onStep: (s: Step) => void; signal: AbortSignal; onText?: (t: string) => void;
          creations: CreationLog; onCard?: (card: ApprovalCard) => void; maxLoopMs?: number; canAsk: boolean;
          /** The open chat's to-do panel follows the list. A mission has no stream: the screen reads it again. */
          onTodos?: (items: unknown) => void;
        }
        const execute = (db: Db | null, c: RunParts): Promise<AnswerResult> => {
          const agent: AnswerDeps["agent"] | undefined = agentOn
            ? (a) => runAgent({ ...a, backend }, {
              cfg: dcfg, db, complete: c.complete, onStep: c.onStep, ...(deps.native ? { web: deps.native } : {}), webOn: useWeb,
              pulls: () => listPullsForAgent(dcfg, "open", false), signal: c.signal, ...(c.onText ? { onText: c.onText } : {}), ...agentExtras(c),
              toolSet, todos: {
                get: () => listTodos(dcfg.dataDir, id),
                set: (items) => {
                  const r = setTodos(dcfg.dataDir, id, items);
                  if (r.ok) c.onTodos?.(r.items);
                  return r;
                },
              },
            })
            : undefined;
          const common = { complete: c.complete, onStep: c.onStep, backend, backendId: info?.picked ?? null, signal: c.signal, ...(c.onText ? { onText: c.onText } : {}), ...(memory ? { memory } : {}), ...(skill ? { skill } : {}), ...(agent ? { agent } : {}) };
          return db && !useWeb
            ? answer(dcfg, db, { history, question, notesOnly, ...(attachmentInput ? { attachments: attachmentInput } : {}) }, common)
            : openAnswer(db, { history, question, webSearch: useWeb, ...(attachmentInput ? { attachments: attachmentInput } : {}) }, { ...common, ...(deps.native ? { web: deps.native } : {}) });
        };
        const runAll = async (c: RunParts): Promise<AnswerResult> => {
          const indexed = await withIndex((db) => execute(db, c));
          return indexed ?? (notesOnly ? { ok: false, text: NOTES_NEED_INDEX, sources: [] } : await execute(null, c));
        };

        // A background mission: the same run, but the engine keeps it going and writes the reply into the chat.
        if (body["mission"] === true) {
          if (!agentOn) return reply({ ok: false, text: "A mission needs Agent mode. Turn Agent on and try again.", sources: [] });
          const started = missions.start({
            chatId: id,
            title: maskForStorage(question),
            run: (m) => runAll({
              complete: (r) => deps.complete({ ...r, sessionId: id, signal: r.signal ?? m.signal }),
              onStep: m.onStep, signal: m.signal, creations: m.creations, maxLoopMs: MISSION_LOOP_MS, canAsk: true,
            }),
            onFinish: (view, result) => {
              if (view.status === "done" && result?.trail) proposeStepList(dcfg.dataDir, view.title, result.trail);
              store.append(id, {
                role: "assistant",
                text: result?.text ?? view.summary ?? "The mission ended.",
                sources: result?.sources ?? [], trace: view.steps, mission: view.id,
                ...(view.created.length ? { created: view.created } : {}),
                ...(result?.needsInput ? { needsInput: result.needsInput } : {}),
                ...(view.status === "failed" ? { error: true } : {}),
              });
            },
          });
          if (!started.ok) return reply({ ok: false, text: started.error, sources: [] });
          if (live) {
            live({ type: "mission", mission: withApprovals(started.mission) });
            return void res.end();
          }
          return json(res, 202, { ok: true, mission: withApprovals(started.mission) });
        }

        const creations = new CreationLog();
        const onCard = live ? (card: ApprovalCard): void => live?.({ type: "approval", approval: card }) : undefined;
        return reply(await runAll({ complete, onStep, signal: ctrl.signal, ...(onText ? { onText } : {}), creations, canAsk: !!live, ...(onCard ? { onCard } : {}), onTodos: (items) => live?.({ type: "todos", items }) }));
      }
    }

    if (path === "/api/command" && method === "POST") {
      const body = await readJson(req);
      const line = typeof body["line"] === "string" ? body["line"] : "";
      const chatId = typeof body["chatId"] === "string" && isChatId(body["chatId"]) ? body["chatId"] : null;
      const parsed = parseSlash(line, await commandTable());
      if (!parsed.ok) return json(res, 400, { ok: false, error: parsed.error });
      const argv = parsed.argv;
      if (parsed.heavy && !lock.tryAcquire(parsed.spec.name)) {
        return json(res, 409, { ok: false, busy: true, error: `/${lock.running ?? "another command"} is still running. Wait for it to finish.` });
      }
      const live = wantsNdjson(req) ? startStream(res) : null;
      let sent = 0;
      live?.({ type: "started", command: parsed.display });
      const onChunk = (chunk: string): void => {
        if (!live || sent >= MAX_STREAM_CHARS) return;
        const part = chunk.slice(0, MAX_STREAM_CHARS - sent);
        sent += part.length;
        live({ type: "output", chunk: part, ...(sent >= MAX_STREAM_CHARS ? { truncated: true } : {}) });
      };
      let r;
      try {
        r = await runProcess(argv, cfg.root, onChunk);
      } finally {
        if (parsed.heavy) lock.release();
      }
      const output = [r.stdout.trimEnd(), r.stderr.trimEnd()].filter(Boolean).join("\n") || "(no output)";
      const text = r.timedOut ? `${output}\n\nStopped: it ran too long.` : output;
      if (chatId && store.get(chatId)) {
        store.append(chatId, { role: "user", text: parsed.display });
        store.append(chatId, { role: "assistant", text: "```\n" + text + "\n```", ...(r.code === 0 ? {} : { error: true }) });
      }
      if (live) {
        if (sent === 0) onChunk(text); // a runner that does not stream still shows its result
        live({ type: "done", ok: r.code === 0, code: r.code, command: parsed.display, ...(r.timedOut ? { timedOut: true } : {}), chat: chatId ? store.get(chatId) : null });
        return void res.end();
      }
      return json(res, 200, { ok: r.code === 0, code: r.code, command: parsed.display, output: text, chat: chatId ? store.get(chatId) : null });
    }

    if (path === "/api/feedback" && method === "POST") {
      const body = await readJson(req);
      const r = recordFeedback(dcfg.dataDir, body, (cid) => store.get(cid) !== null);
      if (!r.ok) throw new HttpError(r.status, r.error);
      return json(res, 200, { ok: true });
    }

    if (path === "/api/inbox" && method === "GET") return json(res, 200, buildInbox(dcfg));

    if (path === "/api/inbox/note" && method === "GET") {
      const id = new URL(req.url ?? "/", "http://x").searchParams.get("id") ?? "";
      if (!isNoteId(id)) throw new HttpError(400, "That is not a note id.");
      const n = inboxNote(dcfg, id);
      if (!n) throw new HttpError(404, "No such note.");
      return json(res, 200, n);
    }

    const nm = /^\/api\/notes\/([^/]+)\/(status|undo)$/.exec(path);
    if (nm && method === "POST") {
      const id = nm[1] as string;
      if (!isNoteId(id)) throw new HttpError(400, "That is not a note id.");
      const body = await readJson(req);
      if (!loadVault(dcfg.vaultDir).notes.some((n) => n.meta.id === id)) throw new HttpError(404, "No such note.");
      if (nm[2] === "undo") {
        const snap = changed.get(id);
        if (!snap) throw new HttpError(409, "Nothing to undo for this note.");
        const r = revertNoteStatus(dcfg, snap, "chat");
        if (!r.ok) throw new HttpError(409, `Could not undo: ${r.reason}`);
        changed.delete(id);
        await reindex();
        return json(res, 200, { ok: true, id, status: snap.from });
      }
      const to = body["to"];
      if (to !== "active" && to !== "deprecated") throw new HttpError(400, "Use to: active or deprecated.");
      const from = body["from"];
      const FROM = ["proposed", "shadow", "active"];
      if (from !== undefined && (typeof from !== "string" || !FROM.includes(from))) throw new HttpError(400, "Bad from.");
      const r = setNoteStatus(dcfg, id, to, { via: "chat", ...(from ? { from: from as "proposed" | "shadow" | "active" } : {}) });
      if (!r.ok) {
        const status = r.code === "not-found" ? 404 : r.code === "invalid" ? 422 : 409;
        throw new HttpError(status, r.reason ?? "That change was refused.");
      }
      if (r.snapshot) {
        changed.set(id, r.snapshot);
        if (changed.size > MAX_UNDO) changed.delete(changed.keys().next().value as string);
      }
      await reindex();
      return json(res, 200, { ok: true, id, from: r.from, to: r.to, fields: r.changes.map((c) => c.field), undoable: !!r.snapshot });
    }

    if (path === "/api/reports" && method === "GET") return json(res, 200, { reports: listReports(dcfg) });

    if (path === "/api/report" && method === "GET") {
      const p = new URL(req.url ?? "/", "http://x").searchParams.get("path") ?? "";
      const hit = safeReportPath(dcfg, p);
      if (!hit) throw new HttpError(404, "No such report.");
      const r = readReport(hit.file);
      return json(res, 200, { path: hit.rel, name: hit.rel.split("/").pop(), kind: hit.kind, ...r });
    }

    if (path === "/api/qa/runs" && method === "GET") return json(res, 200, listQaRuns(dcfg));

    if (path === "/api/qa/run" && method === "GET") {
      const id = new URL(req.url ?? "/", "http://x").searchParams.get("id") ?? "";
      const detail = getQaRun(dcfg, id);
      if (!detail) throw new HttpError(404, "No such QA run.");
      const view = parseView(new URL(req.url ?? "/", "http://x").searchParams.get("view"));
      return json(res, 200, { ...detail, evidence: runEvidence(dcfg, detail), report: renderReport(qaRunModel(detail), view) });
    }

    // Repeated steps: saved from a passed run; replay is dry unless {"run": true} is sent. Never calls a model.
    if (path === "/api/steps" && method === "GET") return json(res, 200, { steps: listStepLists(dcfg.dataDir) });
    if (path === "/api/steps" && method === "POST") {
      const body = await readJson(req);
      const runId = typeof body["runId"] === "string" ? body["runId"] : "";
      const detail = getQaRun(dcfg, runId);
      if (!detail) throw new HttpError(404, "No such QA run.");
      const steps = stepsFromRun(detail);
      if (!steps.length) throw new HttpError(409, "Only a run that passed can be saved as steps.");
      try {
        const name = typeof body["name"] === "string" && body["name"].trim() ? body["name"] : `Steps from ${runId}`;
        return json(res, 201, { steps: saveStepList(dcfg.dataDir, { name, sourceRunId: runId, steps }) });
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : "Could not save the steps.");
      }
    }
    const stepsOne = /^\/api\/steps\/(st_[a-f0-9]{12})(\/approve)?$/.exec(path);
    if (stepsOne && stepsOne[2] && method === "POST") {
      const list = approveStepList(dcfg.dataDir, stepsOne[1] as string);
      if (!list) throw new HttpError(404, "No such step list.");
      return json(res, 200, { steps: list });
    }
    if (stepsOne && !stepsOne[2] && method === "DELETE") {
      if (!deleteStepList(dcfg.dataDir, stepsOne[1] as string)) throw new HttpError(404, "No such step list.");
      return json(res, 200, { deleted: true });
    }
    const stepsReplay = /^\/api\/steps\/([^/]+)\/replay$/.exec(path);
    if (stepsReplay && method === "POST") {
      const id = decodeURIComponent(stepsReplay[1] || "");
      const list = isStepListId(id) ? getStepList(dcfg.dataDir, id) : null;
      if (!list) throw new HttpError(404, "No such step list.");
      const body = await readJson(req);
      return json(res, 200, await replayStepList(dcfg, list, { dryRun: body["run"] !== true }));
    }

    // Follow-ups and per-session tasks (stored on this machine; text with a secret is refused).
    if (path === "/api/followups" && method === "GET") {
      const st = new URL(req.url ?? "/", "http://x").searchParams.get("status");
      return json(res, 200, { followups: listFollowups(dcfg.dataDir, st === "open" || st === "done" ? st : undefined) });
    }
    if (path === "/api/followups" && method === "POST") {
      const body = await readJson(req);
      try {
        return json(res, 201, { followup: addFollowup(dcfg.dataDir, { text: body["text"], owner: body["owner"], due: body["due"], link: body["link"] }) });
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : "Could not save the follow-up.");
      }
    }
    const followupMatch = /^\/api\/followups\/([^/]+)$/.exec(path);
    if (followupMatch && method === "PATCH") {
      const body = await readJson(req);
      const id = decodeURIComponent(followupMatch[1] || "");
      try {
        const updated = isItemId(id) ? updateFollowup(dcfg.dataDir, id, { status: body["status"], owner: body["owner"], due: body["due"], text: body["text"] }) : null;
        if (!updated) throw new HttpError(404, "Follow-up not found.");
        return json(res, 200, { followup: updated });
      } catch (e) {
        if (e instanceof HttpError) throw e;
        throw new HttpError(400, e instanceof Error ? e.message : "Could not update the follow-up.");
      }
    }
    if (path === "/api/tasks" && method === "GET") {
      const sid = new URL(req.url ?? "/", "http://x").searchParams.get("session") ?? "";
      return json(res, 200, { tasks: isItemId(sid) ? listTasks(dcfg.dataDir, sid) : [] });
    }
    if (path === "/api/tasks" && method === "POST") {
      const body = await readJson(req);
      try {
        return json(res, 201, { task: addTask(dcfg.dataDir, body["sessionId"], body["text"]) });
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : "Could not save the task.");
      }
    }
    const taskMatch = /^\/api\/tasks\/([^/]+)$/.exec(path);
    if (taskMatch && method === "PATCH") {
      const body = await readJson(req);
      const id = decodeURIComponent(taskMatch[1] || "");
      try {
        const updated = isItemId(id) ? updateTask(dcfg.dataDir, id, body["status"]) : null;
        if (!updated) throw new HttpError(404, "Task not found.");
        return json(res, 200, { task: updated });
      } catch (e) {
        if (e instanceof HttpError) throw e;
        throw new HttpError(400, e instanceof Error ? e.message : "Could not update the task.");
      }
    }

    if (path === "/api/qa/compare" && method === "GET") {
      const q = new URL(req.url ?? "/", "http://x").searchParams;
      const cmp = compareQaRuns(dcfg, q.get("base") ?? "", q.get("head") ?? "");
      if (!cmp) throw new HttpError(404, "One or both QA runs were not found.");
      return json(res, 200, cmp);
    }

    if (path === "/api/qa/suite" && method === "GET") return json(res, 200, listQaSuite(dcfg));

    if (path === "/api/qa/governance" && method === "GET") return json(res, 200, listGovernanceAndCost(dcfg));

    if (path === "/api/qa/driver" && method === "GET") return json(res, 200, await cuaDriverStatus(dcfg));

    if (path === "/api/qa/live/status" && method === "GET") {
      return json(res, 200, { ...liveQa.getSnapshot(), hints: loadQaHints(dcfg) });
    }

    if (path === "/api/qa/live/control" && method === "POST") {
      const body = await readJson(req);
      const act = body["action"];
      if (act === "pause") return json(res, 200, liveQa.pause());
      if (act === "resume") return json(res, 200, liveQa.resume());
      if (act === "step") return json(res, 200, liveQa.stepOver());
      if (act === "abort") return json(res, 200, liveQa.abort());
      if (act === "hint") {
        const hint = typeof body["hint"] === "string" ? body["hint"].trim() : "";
        if (!hint) throw new HttpError(400, "Provide hint text.");
        return json(res, 200, liveQa.injectHint(hint));
      }
      throw new HttpError(400, "Use action: pause, resume, step, hint, or abort.");
    }

    if (path === "/api/qa/triage" && method === "POST") {
      const body = await readJson(req);
      const act = body["action"];
      if (act !== "real_bug" && act !== "update_baseline" && act !== "flaky_hint") {
        throw new HttpError(400, "Use action: real_bug, update_baseline, or flaky_hint.");
      }
      const runId = typeof body["runId"] === "string" ? body["runId"] : "";
      const journey = typeof body["journey"] === "string" ? body["journey"] : "";
      const step = typeof body["step"] === "string" ? body["step"] : "";
      if (!runId || !journey || !step) throw new HttpError(400, "runId, journey, and step are required.");
      const resTriage = applyTriageDecision(dcfg, {
        action: act as TriageAction,
        runId,
        journey,
        step,
        ...(typeof body["expected"] === "string" ? { expected: body["expected"] } : {}),
        ...(typeof body["actual"] === "string" ? { actual: body["actual"] } : {}),
        ...(typeof body["width"] === "number" ? { width: body["width"] } : {}),
        ...(typeof body["screenshotPath"] === "string" ? { screenshotPath: body["screenshotPath"] } : {}),
        ...(typeof body["hint"] === "string" ? { hint: body["hint"] } : {}),
      });
      return json(res, resTriage.ok ? 200 : 400, resTriage);
    }

    if (path === "/api/qa/evidence" && method === "GET") {
      const id = new URL(req.url ?? "/", "http://x").searchParams.get("id") ?? "";
      const built = await buildPrEvidencePacket(dcfg, id);
      if (!built) throw new HttpError(404, "No such QA run.");
      return json(res, 200, built);
    }

    if (path === "/api/qa/pr-readiness" && method === "GET") {
      const repo = new URL(req.url ?? "/", "http://x").searchParams.get("repo") ?? undefined;
      const h = openIndex();
      try {
        return json(res, 200, buildPrReadinessReport(dcfg, h?.db ?? null, { ...(repo ? { repo } : {}) }));
      } finally {
        h?.release();
      }
    }

    if (path === "/api/qa/backend-check" && method === "POST") {
      return json(res, 200, await runBackendQaSuite(dcfg));
    }

    if (path === "/api/qa/record/draft" && method === "POST") {
      const body = await readJson(req);
      const id = typeof body["id"] === "string" ? body["id"].trim() : "";
      const title = typeof body["title"] === "string" ? body["title"].trim() : "";
      const area = typeof body["area"] === "string" ? body["area"].trim() : "ui";
      const events = Array.isArray(body["events"]) ? (body["events"] as RecordedEvent[]) : [];
      if (!id || !title) throw new HttpError(400, "id and title are required.");
      const draft = draftJourneyFromRecording(dcfg, {
        id,
        title,
        area,
        tier: body["tier"] === 1 ? 1 : 0,
        events,
        writeProposal: body["writeProposal"] === true,
      });
      return json(res, 200, draft);
    }

    if (path === "/api/advisor" && method === "GET") {
      const q = new URL(req.url ?? "/", "http://x").searchParams;
      const query = q.get("q") ?? "";
      if (!query.trim()) throw new HttpError(400, "Missing query q.");
      const repo = q.get("repo") ?? undefined;
      const filePath = q.get("path") ?? undefined;
      const h = openIndex();
      try {
        return json(res, 200, adviseDeveloper(dcfg, h?.db ?? null, query, { ...(repo ? { repo } : {}), ...(filePath ? { path: filePath } : {}) }));
      } finally {
        h?.release();
      }
    }

    if (path === "/api/skills" && method === "GET") {
      const cat = new URL(req.url ?? "/", "http://x").searchParams.get("category");
      const valid = cat === "security" || cat === "qa" || cat === "qe" || cat === "core" ? (cat as SkillCategory) : undefined;
      return json(res, 200, { skills: listSkills(dcfg.root, valid, generatedSkillsDir(dcfg.dataDir)) });
    }

    if (path === "/api/skill" && method === "GET") {
      const name = new URL(req.url ?? "/", "http://x").searchParams.get("name") ?? "";
      const skill = getSkill(dcfg.root, name, generatedSkillsDir(dcfg.dataDir));
      if (!skill) throw new HttpError(404, "No such skill.");
      return json(res, 200, skill);
    }

    if (path === "/api/qe/trajectory" && method === "GET") {
      const repo = new URL(req.url ?? "/", "http://x").searchParams.get("repo") ?? undefined;
      const h = openIndex();
      try {
        return json(res, 200, analyzeCommitTrajectory(dcfg, h?.db ?? null, { ...(repo ? { repo } : {}) }));
      } finally {
        h?.release();
      }
    }

    if (path === "/api/qe/refine" && method === "GET") {
      const repo = new URL(req.url ?? "/", "http://x").searchParams.get("repo") ?? undefined;
      const h = openIndex();
      try {
        return json(res, 200, analyzeRefinementAndKbDrift(dcfg, h?.db ?? null, { ...(repo ? { repo } : {}) }));
      } finally {
        h?.release();
      }
    }

    if (path === "/api/qa/bug-sheet" && method === "GET") {
      const id = new URL(req.url ?? "/", "http://x").searchParams.get("id") ?? "";
      const sheet = buildBugSheet(dcfg, id);
      if (!sheet) throw new HttpError(404, "No such QA run.");
      return json(res, 200, sheet);
    }

    if (path === "/api/qa/openapi" && method === "POST") {
      const body = await readJson(req);
      const baseUrl = typeof body["baseUrl"] === "string" ? body["baseUrl"].trim() : "";
      const specText = typeof body["specText"] === "string" ? body["specText"] : "";
      if (!baseUrl) throw new HttpError(400, "baseUrl is required.");
      try {
        return json(res, 200, await runOpenApiChecks(dcfg, { baseUrl, specText }));
      } catch (e) {
        throw new HttpError(400, (e as Error).message);
      }
    }

    if (path === "/api/qa/security-probes" && method === "POST") {
      const body = await readJson(req);
      const baseUrl = typeof body["baseUrl"] === "string" ? body["baseUrl"].trim() : "";
      const paths = Array.isArray(body["paths"]) ? body["paths"].filter((p): p is string => typeof p === "string") : undefined;
      if (!baseUrl) throw new HttpError(400, "baseUrl is required.");
      try {
        return json(res, 200, await runSecurityProbes(dcfg, { baseUrl, ...(paths ? { paths } : {}) }));
      } catch (e) {
        throw new HttpError(400, (e as Error).message);
      }
    }

    if (path === "/api/qa/crawlers" && method === "GET") {
      return json(res, 200, await probeDesktopCrawlers(dcfg));
    }

    if (path === "/api/qa/crawl" && method === "POST") {
      const body = await readJson(req);
      const matchTitle = typeof body["matchTitle"] === "string" ? body["matchTitle"].trim() : undefined;
      const dryRun = body["dryRun"] !== false;
      const maxActions = typeof body["maxActions"] === "number" ? body["maxActions"] : 5;
      try {
        return json(res, 200, await crawlDesktopApp(dcfg, { ...(matchTitle ? { matchTitle } : {}), dryRun, maxActions, tier: body["tier"] === 1 ? 1 : 0 }));
      } catch (e) {
        throw new HttpError(400, (e as Error).message);
      }
    }

    if (path === "/api/qa/features" && method === "GET") {
      const q = new URL(req.url ?? "/", "http://x").searchParams.get("q") ?? "";
      return json(res, 200, { features: findFeatureEntry(dcfg, q) });
    }

    if (path === "/api/qe/constraint" && method === "POST") {
      const body = await readJson(req);
      const pattern = typeof body["pattern"] === "string" ? body["pattern"].trim() : "";
      if (!pattern) throw new HttpError(400, "pattern is required.");
      return json(res, 200, recommendDurableConstraint({
        pattern,
        occurrences: typeof body["occurrences"] === "number" ? body["occurrences"] : 1,
        mechanicallyDetectable: body["mechanicallyDetectable"] === true,
        canDesignOutInTypesOrApi: body["canDesignOutInTypesOrApi"] === true,
        isMultiStepProcedure: body["isMultiStepProcedure"] === true,
      }));
    }

    if (path === "/api/reo/agents" && method === "GET") {
      const prebuilt = getEffectiveAgents(dcfg.dataDir).map((a) => ({ ...a, createdBy: "system" as const, origin: "built-in" as const }));
      const custom = listCustomAgents(dcfg.dataDir);
      const builtinTools = BUILTIN_TOOLS.map((t) => ({ ...t, createdBy: "system" as const, origin: "built-in" as const, status: "active" as const }));
      const compositeTools = listCompositeTools(dcfg.dataDir);
      const mcpTools = listDiscoveredMcpTools(dcfg.dataDir).map((t) => ({ ...t, createdBy: "system" as const, origin: "external-mcp" as const, status: "active" as const }));
      return json(res, 200, {
        agents: [...prebuilt, ...custom],
        tools: [...builtinTools, ...compositeTools, ...mcpTools],
      });
    }

    const agentProfMatch = /^\/api\/reo\/agents\/([a-z]+)$/.exec(path);
    if (agentProfMatch && method === "PUT") {
      const id = agentProfMatch[1] as AgentId;
      if (!PREBUILT_AGENTS.some((a) => a.id === id)) throw new HttpError(404, "Agent not found.");
      const body = await readJson(req);
      const agent = saveAgentProfile(dcfg.dataDir, id, body);
      return json(res, 200, { ok: true, agent });
    }

    if (path === "/api/reo/system" && method === "GET") {
      const { notes, problems } = loadVault(dcfg.vaultDir);
      return json(res, 200, {
        repos: dcfg.repos.map((r) => ({ id: r.id, label: r.module || r.id, path: r.path })),
        vaultNotes: notes.length,
        vaultProblems: problems.length,
        skillsCount: listSkills(dcfg.root, undefined, generatedSkillsDir(dcfg.dataDir)).length,
        defectsCount: listProductionDefects(dcfg.dataDir).length,
        guardrails: {
          readOnlyRepos: true,
          maskingGate: "100% synthetic block",
          localOnlyProbes: true,
          erpWritesBlocked: true,
        },
      });
    }

    if (path === "/api/reo/notes" && method === "GET") {
      const { notes } = loadVault(dcfg.vaultDir);
      return json(res, 200, {
        notes: notes.map((n) => ({
          id: n.meta.id,
          title: n.meta.title || n.meta.id,
          type: n.meta.type,
          status: n.meta.status,
          audience: n.meta.audience,
          ref: n.meta.id,
          anchors: n.meta.code_anchors?.length ?? 0,
        })),
      });
    }

    if (path === "/api/reo/route" && method === "POST") {
      const body = await readJson(req);
      const prompt = typeof body["prompt"] === "string" ? body["prompt"] : "";
      return json(res, 200, routeIntentToAgents(prompt, getLearnedRouting(dcfg.dataDir)));
    }

    if (path === "/api/reo/mission" && method === "POST") {
      const body = await readJson(req);
      const prompt = typeof body["prompt"] === "string" ? body["prompt"].trim() : "";
      if (!prompt) throw new HttpError(400, "prompt is required.");
      const rawMid = typeof body["missionId"] === "string" ? body["missionId"].trim() : "";
      const missionId = rawMid && /^mission-[a-z0-9]+$/.test(rawMid) ? rawMid : undefined;
      const ac = new AbortController();
      req.on("close", () => ac.abort());
      res.writeHead(200, { "Content-Type": NDJSON, "Cache-Control": "no-store" });
      await runAgenticMission(
        dcfg,
        prompt,
        (ev) => {
          if (!res.writableEnded) res.write(JSON.stringify(ev) + "\n");
        },
        { ...(missionId ? { missionId } : {}), signal: ac.signal },
      );
      return void res.end();
    }

    const missionMsgMatch = /^\/api\/reo\/mission\/(mission-[a-z0-9]+)\/message$/.exec(path);
    if (missionMsgMatch && method === "POST") {
      const body = await readJson(req);
      const text = typeof body["text"] === "string" ? body["text"] : "";
      const out = postMissionMessage(missionMsgMatch[1]!, text);
      if (!out.accepted) throw new HttpError(out.reason === "Mission is not active." ? 404 : 400, out.reason || "Rejected.");
      return json(res, 200, { ok: true, ...out });
    }

    const missionStopMatch = /^\/api\/reo\/mission\/(mission-[a-z0-9]+)\/stop$/.exec(path);
    if (missionStopMatch && method === "POST") {
      if (!abortMission(missionStopMatch[1]!)) throw new HttpError(404, "Mission is not active.");
      return json(res, 200, { ok: true });
    }

    const missionFbMatch = /^\/api\/reo\/mission\/(mission-[a-z0-9-]+)\/feedback$/.exec(path);
    if (missionFbMatch && method === "POST") {
      const body = await readJson(req);
      const rating = body["rating"];
      if (rating !== "up" && rating !== "down") throw new HttpError(400, "rating must be 'up' or 'down'.");
      const note = typeof body["note"] === "string" ? body["note"] : undefined;
      try {
        recordMissionFeedback(dcfg.dataDir, missionFbMatch[1]!, rating, note);
        return json(res, 200, { ok: true });
      } catch (e) {
        throw new HttpError(400, (e as Error).message);
      }
    }

    if (path === "/api/reo/missions/active" && method === "GET") {
      return json(res, 200, { missions: listActiveMissions() });
    }

    if (path === "/api/reo/create" && method === "POST") {
      const body = await readJson(req);
      const kind = body["kind"];
      const description = typeof body["description"] === "string" ? body["description"].trim() : "";
      const name = typeof body["name"] === "string" ? body["name"].trim() : undefined;
      if (!description) throw new HttpError(400, "description is required.");
      try {
        if (kind === "agent") {
          const item = createCustomAgent(dcfg.dataDir, dcfg.root, { description, ...(name ? { name } : {}), createdBy: "reo", origin: "chat" });
          return json(res, 201, { ok: true, kind, item });
        }
        if (kind === "tool") {
          const item = createCompositeTool(dcfg.dataDir, dcfg.root, { description, ...(name ? { name } : {}), createdBy: "reo", origin: "chat" });
          return json(res, 201, { ok: true, kind, item });
        }
        if (kind === "skill") {
          const skillName = (name || description.split(/\s+/).slice(0, 3).join("-")).toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "qa-custom";
          const item = createGeneratedSkill(dcfg.dataDir, dcfg.root, {
            name: skillName,
            description,
            body: `# ${skillName}\n\n${description}\n\n1. Run targeted read-only checks cleanly.\n2. Record findings in Defects.`,
            origin: "chat",
          });
          return json(res, 201, { ok: true, kind, item });
        }
        throw new HttpError(400, "kind must be agent, tool, or skill.");
      } catch (e) {
        if (e instanceof HttpError) throw e;
        throw new HttpError(400, (e as Error).message);
      }
    }

    const customAgentMatch = /^\/api\/reo\/custom-agents\/(custom-[a-z0-9-]+)$/.exec(path);
    if (customAgentMatch && method === "PATCH") {
      const body = await readJson(req);
      const st = body["status"];
      if (st !== "active" && st !== "disabled") throw new HttpError(400, "status must be active or disabled.");
      const updated = updateCustomAgentStatus(dcfg.dataDir, customAgentMatch[1]!, st);
      if (!updated) throw new HttpError(404, "Custom agent not found.");
      return json(res, 200, { ok: true, agent: updated });
    }
    if (customAgentMatch && method === "DELETE") {
      if (!deleteCustomAgent(dcfg.dataDir, customAgentMatch[1]!)) throw new HttpError(404, "Custom agent not found.");
      return json(res, 200, { ok: true });
    }

    const customToolMatch = /^\/api\/reo\/custom-tools\/(reo_[a-z0-9_]+)$/.exec(path);
    if (customToolMatch && method === "PATCH") {
      const body = await readJson(req);
      const st = body["status"];
      if (st !== "active" && st !== "disabled") throw new HttpError(400, "status must be active or disabled.");
      const updated = updateCompositeToolStatus(dcfg.dataDir, customToolMatch[1]!, st);
      if (!updated) throw new HttpError(404, "Composite tool not found.");
      return json(res, 200, { ok: true, tool: updated });
    }
    if (customToolMatch && method === "DELETE") {
      if (!deleteCompositeTool(dcfg.dataDir, customToolMatch[1]!)) throw new HttpError(404, "Composite tool not found.");
      return json(res, 200, { ok: true });
    }

    const genSkillMatch = /^\/api\/reo\/generated-skills\/([a-z0-9-]+)$/.exec(path);
    if (genSkillMatch && method === "DELETE") {
      if (!deleteGeneratedSkill(dcfg.dataDir, genSkillMatch[1]!)) throw new HttpError(404, "Generated skill not found.");
      return json(res, 200, { ok: true });
    }

    if (path === "/api/reo/learning" && method === "GET") {
      const store = loadLearningStore(dcfg.dataDir);
      const createdAgents = listCustomAgents(dcfg.dataDir).filter((a) => a.createdBy === "reo");
      const createdTools = listCompositeTools(dcfg.dataDir).filter((t) => t.createdBy === "reo");
      const createdSkills = listSkills(dcfg.root, undefined, generatedSkillsDir(dcfg.dataDir)).filter((s) => s.createdBy === "reo");
      return json(res, 200, {
        routing: store.routing,
        toolStats: store.toolStats,
        patterns: store.patterns.slice(0, 30),
        lessons: store.lessons,
        feedbackCount: store.feedback.length,
        createdItems: [
          ...createdAgents.map((a) => ({ kind: "agent", id: a.id, name: a.name, origin: a.origin, createdAt: a.createdAt })),
          ...createdTools.map((t) => ({ kind: "tool", id: t.id, name: t.name, origin: t.origin, createdAt: t.createdAt })),
          ...createdSkills.map((s) => ({ kind: "skill", id: s.name, name: s.name, origin: s.origin || "chat", createdAt: "" })),
        ],
      });
    }

    const lessonDelMatch = /^\/api\/reo\/learning\/lessons\/(les-[a-z0-9]+)$/.exec(path);
    if (lessonDelMatch && method === "DELETE") {
      if (!deleteLesson(dcfg.dataDir, lessonDelMatch[1]!)) throw new HttpError(404, "Lesson not found.");
      return json(res, 200, { ok: true });
    }

    if (path === "/api/reo/learning/reset" && method === "POST") {
      const body = await readJson(req);
      if (body["confirm"] !== true) throw new HttpError(400, "confirm: true is required.");
      resetLearning(dcfg.dataDir);
      return json(res, 200, { ok: true });
    }

    if (path === "/api/reo/memory" && method === "GET") {
      const qs = new URL(req.url ?? "/", "http://127.0.0.1").searchParams;
      const layer = qs.get("layer") as MemoryLayer | null;
      const confidence = qs.get("confidence") as MemoryConfidence | null;
      const query = qs.get("q") || undefined;
      return json(res, 200, {
        entries: listMemory(dcfg.dataDir, {
          ...(layer ? { layer } : {}),
          ...(confidence ? { confidence } : {}),
          ...(query ? { query } : {}),
        }),
      });
    }

    if (path === "/api/reo/memory" && method === "POST") {
      const body = await readJson(req);
      const layer = body["layer"];
      const title = typeof body["title"] === "string" ? body["title"].trim() : "";
      const content = typeof body["content"] === "string" ? body["content"].trim() : "";
      if (layer !== "project" && layer !== "execution" && layer !== "procedural") {
        throw new HttpError(400, "layer must be project, execution, or procedural.");
      }
      if (!title || !content) throw new HttpError(400, "title and content are required.");
      const entry = addMemory(dcfg.dataDir, {
        layer,
        confidence: body["confidence"] === "verified" ? "verified" : "hypothesis",
        title,
        content,
        tags: Array.isArray(body["tags"]) ? body["tags"].map(String) : [],
        source: typeof body["source"] === "string" ? body["source"] : "manual",
      });
      return json(res, 201, { ok: true, entry });
    }

    const memVerifyMatch = /^\/api\/reo\/memory\/(mem-[a-z0-9-]+)\/verify$/.exec(path);
    if (memVerifyMatch && method === "PUT") {
      const entry = verifyMemory(dcfg.dataDir, memVerifyMatch[1]!);
      if (!entry) throw new HttpError(404, "Memory entry not found.");
      return json(res, 200, { ok: true, entry });
    }

    const memDelMatch = /^\/api\/reo\/memory\/(mem-[a-z0-9-]+)$/.exec(path);
    if (memDelMatch && method === "DELETE") {
      if (!deleteMemory(dcfg.dataDir, memDelMatch[1]!)) throw new HttpError(404, "Memory entry not found.");
      return json(res, 200, { ok: true });
    }

    if (path === "/api/reo/automation" && method === "GET") {
      return json(res, 200, { rules: listAutomationRules(dcfg.dataDir) });
    }

    if (path === "/api/reo/automation" && method === "POST") {
      const body = await readJson(req);
      const name = typeof body["name"] === "string" ? body["name"].trim() : "";
      const prompt = typeof body["prompt"] === "string" ? body["prompt"].trim() : "";
      if (!name || !prompt) throw new HttpError(400, "name and prompt are required.");
      const rule = upsertAutomationRule(dcfg.dataDir, {
        name,
        trigger: (typeof body["trigger"] === "string" ? body["trigger"] : "on_commit") as TriggerKind,
        ...(typeof body["schedule"] === "string" ? { schedule: body["schedule"] } : {}),
        prompt,
        enabled: body["enabled"] !== false,
      });
      return json(res, 201, { ok: true, rule });
    }

    const autoRunMatch = /^\/api\/reo\/automation\/([a-z0-9-]+)\/run$/.exec(path);
    if (autoRunMatch && method === "POST") {
      const rule = listAutomationRules(dcfg.dataDir).find((r) => r.id === autoRunMatch[1]);
      if (!rule) throw new HttpError(404, "Automation rule not found.");
      const result = await runAgenticMission(dcfg, rule.prompt, () => {});
      const updated = upsertAutomationRule(dcfg.dataDir, {
        id: rule.id,
        lastRunAt: new Date().toISOString(),
        lastVerdict: result.verdict,
      });
      return json(res, 200, {
        ok: true,
        rule: updated,
        verdict: result.verdict,
        defectsCount: result.defects.length,
        checkpointId: result.checkpointId,
      });
    }

    const autoMatch = /^\/api\/reo\/automation\/([a-z0-9-]+)$/.exec(path);
    if (autoMatch && method === "PUT") {
      const existing = listAutomationRules(dcfg.dataDir).find((r) => r.id === autoMatch[1]);
      if (!existing) throw new HttpError(404, "Automation rule not found.");
      const body = await readJson(req);
      const rule = upsertAutomationRule(dcfg.dataDir, { id: existing.id, ...body });
      return json(res, 200, { ok: true, rule });
    }
    if (autoMatch && method === "DELETE") {
      if (!deleteAutomationRule(dcfg.dataDir, autoMatch[1]!)) throw new HttpError(404, "Automation rule not found.");
      return json(res, 200, { ok: true });
    }

    if (path === "/api/reo/checkpoints" && method === "GET") {
      return json(res, 200, { checkpoints: listCheckpoints(dcfg.dataDir) });
    }

    if (path === "/api/reo/tools/run" && method === "POST") {
      const body = await readJson(req);
      const tool = typeof body["tool"] === "string" ? body["tool"].trim() : "";
      const args = body["args"] && typeof body["args"] === "object" ? (body["args"] as Record<string, unknown>) : {};
      if (!tool) throw new HttpError(400, "tool is required.");
      const entry = BUILTIN_TOOLS.find((t) => t.id === tool);
      const composite = listCompositeTools(dcfg.dataDir).find((t) => t.id === tool);
      // Here every tool that is not known to be read only asks first.
      const ask = toolNeedsConfirmation(dcfg.dataDir, tool, args) ? !(composite && composite.riskTier === "read_only") : !!entry && entry.riskTier !== "read_only";
      if (ask && !confirmGate(res, body, {
        action: "tool-run", what: `Run the tool ${entry?.name ?? composite?.name ?? tool}`,
        where: composite ? `REO composite tool, steps: ${composite.steps.map((x) => x.tool).join(" -> ")}` : tool, sends: args,
      })) return;
      try {
        return json(res, 200, await executeReoTool(dcfg, tool, args, { confirmed: ask }));
      } catch (e) {
        throw new HttpError(400, (e as Error).message);
      }
    }

    if (path === "/api/reo/traces" && method === "GET") {
      return json(res, 200, { traces: listMissionTraces(dcfg.dataDir) });
    }

    if (path === "/api/reo/benchmarks" && method === "GET") {
      return json(res, 200, { benchmarks: listModelBenchmarks(dcfg.dataDir) });
    }

    if (path === "/api/reo/benchmarks/run" && method === "POST") {
      const body = await readJson(req);
      const prompt = typeof body["prompt"] === "string" ? body["prompt"].trim() : "";
      if (!prompt) throw new HttpError(400, "prompt is required.");
      const providers = Array.isArray(body["providers"]) ? body["providers"].map(String) : undefined;
      const expectedKeywords = Array.isArray(body["expectedKeywords"]) ? body["expectedKeywords"].map(String) : undefined;
      try {
        const benchmark = await runModelBenchmark(dcfg, {
          prompt,
          ...(providers ? { providers } : {}),
          ...(expectedKeywords ? { expectedKeywords } : {}),
          liveCall: body["liveCall"] === true,
        });
        return json(res, 200, { ok: true, benchmark });
      } catch (e) {
        throw new HttpError(400, (e as Error).message);
      }
    }

    if (path === "/api/reo/skill-proposals" && method === "GET") {
      return json(res, 200, { proposals: listSkillProposals(dcfg.dataDir) });
    }

    if (path === "/api/reo/skill-proposals" && method === "POST") {
      const body = await readJson(req);
      const title = typeof body["title"] === "string" ? body["title"].trim() : "";
      const rationale = typeof body["rationale"] === "string" ? body["rationale"].trim() : "";
      const proposedPatchMarkdown = typeof body["proposedPatchMarkdown"] === "string" ? body["proposedPatchMarkdown"].trim() : "";
      const targetName = typeof body["targetName"] === "string" ? body["targetName"].trim() : "qe-ast-rules";
      if (!title || !rationale || !proposedPatchMarkdown) {
        throw new HttpError(400, "title, rationale, and proposedPatchMarkdown are required.");
      }
      const proposal = proposeSkillImprovement(dcfg.dataDir, {
        patternKey: typeof body["patternKey"] === "string" ? body["patternKey"] : title.toLowerCase().slice(0, 48),
        targetKind: body["targetKind"] === "vault_rule" ? "vault_rule" : "skill",
        targetName,
        title,
        rationale,
        proposedPatchMarkdown,
      });
      return json(res, 201, { ok: true, proposal });
    }

    const propReviewMatch = /^\/api\/reo\/skill-proposals\/(prop-[a-z0-9-]+)$/.exec(path);
    if (propReviewMatch && method === "PUT") {
      const body = await readJson(req);
      const decision = body["decision"];
      if (decision !== "approved" && decision !== "dismissed") {
        throw new HttpError(400, "decision must be 'approved' or 'dismissed'.");
      }
      const proposal = reviewSkillProposal(dcfg.dataDir, propReviewMatch[1]!, decision, dcfg.vaultDir);
      if (!proposal) throw new HttpError(404, "Skill proposal not found.");
      return json(res, 200, { ok: true, proposal });
    }

    if (path === "/api/defects" && method === "GET") {
      return json(res, 200, { defects: listDefects(dcfg.dataDir) });
    }

    // Plain daily digest: new, recurring and acknowledged defects. Sample records are left out.
    if (path === "/api/defects/digest" && method === "GET") {
      const q = new URL(req.url ?? "/", "http://x").searchParams.get("date") ?? "";
      const date = /^\d{4}-\d{2}-\d{2}$/.test(q) ? q : new Date().toISOString().slice(0, 10);
      const recs = listProductionDefects(dcfg.dataDir);
      const text = buildDailyDigest(recs, date);
      const view = parseView(new URL(req.url ?? "/", "http://x").searchParams.get("view"));
      const open = recs.filter((d) => d.status !== "fixed" && d.status !== "resolved" && d.status !== "false_positive");
      const counts = { total: recs.length, open: open.length, acknowledged: open.filter((d) => d.acknowledged === true).length, recurring: recs.filter((d) => (d.recurrenceCount ?? 1) > 1).length };
      return json(res, 200, { date, text, report: renderReport(digestModel(date, text, counts), view) });
    }

    // Read-only: look-alike notes and notes not updated for a while. Nothing is changed.
    if (path === "/api/notes/hygiene" && method === "GET") {
      return json(res, 200, findNoteHygiene(loadVault(dcfg.vaultDir).notes));
    }

    // Owner-triggered only: reads recent local session records and writes proposed notes. No model call.
    if (path === "/api/notes/lessons" && method === "POST") {
      const r = suggestLessonsForRepos(dcfg.vaultDir, dcfg.repos.map((x) => x.path));
      if (r.written.length) await reindex();
      return json(res, 200, { written: r.written.length, skippedDuplicate: r.skippedDuplicate, blocked: r.blocked });
    }

    if (path === "/api/defects" && method === "POST") {
      const body = await readJson(req);
      const title = typeof body["title"] === "string" ? body["title"].trim() : "";
      if (!title) throw new HttpError(400, "Defect title is required.");
      const rec = upsertDefect(dcfg.dataDir, {
        appName: typeof body["appName"] === "string" ? body["appName"] : "SPIL AURA",
        branch: typeof body["branch"] === "string" ? body["branch"] : "development",
        commitSha: typeof body["commitSha"] === "string" ? body["commitSha"] : "",
        testedDate: typeof body["testedDate"] === "string" ? body["testedDate"] : undefined,
        testedBy: typeof body["testedBy"] === "string" ? body["testedBy"] : "QA Engineer",
        assignedTo: typeof body["assignedTo"] === "string" ? body["assignedTo"] : "",
        agentSource: (["qa", "review", "security", "api", "qe"].includes(String(body["agentSource"])) ? body["agentSource"] : "qa") as "qa" | "review" | "security" | "api" | "qe",
        severity: (["critical", "high", "medium", "low"].includes(String(body["severity"])) ? body["severity"] : "medium") as "critical" | "high" | "medium" | "low",
        title,
        expected: typeof body["expected"] === "string" ? body["expected"] : "",
        actual: typeof body["actual"] === "string" ? body["actual"] : "",
        reproSteps: Array.isArray(body["reproSteps"]) ? body["reproSteps"].map(String) : [],
        codeSuggestion: typeof body["codeSuggestion"] === "string" ? body["codeSuggestion"] : "",
        fileRef: typeof body["fileRef"] === "string" ? body["fileRef"] : "",
        evidencePaths: Array.isArray(body["evidencePaths"]) ? body["evidencePaths"].map(String) : [],
        sample: body["sample"] === true,
        fixture: body["fixture"] === true,
      });
      return json(res, 200, { defect: rec });
    }

    // XLSX, Word, CSV and PDF downloads (the PDF is a real file, written by util/pdf.ts).
    if (path === "/api/export" && method === "POST") {
      const body = await readJson(req);
      try {
        return json(res, 200, await exportFile(dcfg, { kind: body["kind"], format: body["format"], runId: body["runId"], ids: body["ids"], text: body["text"] }));
      } catch (e) {
        if (e instanceof ExportError) throw new HttpError(400, e.message);
        throw e;
      }
    }

    if (path === "/api/restore-points" && method === "GET") return json(res, 200, { points: listRestorePoints(dcfg.dataDir) });
    const restoreMatch = /^\/api\/restore-points\/(rp-\d{13}-[a-f0-9]{8})\/restore$/.exec(path);
    if (restoreMatch && method === "POST") {
      const point = restorePoint({ dataDir: dcfg.dataDir, vaultDir: dcfg.vaultDir }, restoreMatch[1] as string);
      if (!point) throw new HttpError(404, "No such restore point.");
      if (point.area === "vault") await reindex();
      return json(res, 200, { restored: point });
    }

    if (path === "/api/defects/report" && method === "POST") {
      const body = await readJson(req);
      const ids = Array.isArray(body["ids"]) ? body["ids"].map(String) : null;
      // Sample records never go into an exported report.
      const all = listProductionDefects(dcfg.dataDir);
      const filtered = ids && ids.length ? all.filter((d) => ids.includes(d.id)) : all;
      const html = generateDefectReportHtml(filtered, {
        appName: typeof body["appName"] === "string" ? body["appName"] : undefined,
        branch: typeof body["branch"] === "string" ? body["branch"] : undefined,
        generatedBy: typeof body["generatedBy"] === "string" ? body["generatedBy"] : undefined,
      });
      const outPath = saveDefectReportHtml(dcfg.root, html, typeof body["branch"] === "string" ? body["branch"] : "defects");
      return json(res, 200, { ok: true, path: outPath, html });
    }

    if (path === "/api/defects/notify-teams" && method === "POST") {
      const body = await readJson(req);
      const recipientName = typeof body["recipientName"] === "string" && body["recipientName"].trim() ? body["recipientName"].trim() : "Engineering Team";
      const note = typeof body["note"] === "string" ? body["note"] : "";
      const ids = Array.isArray(body["ids"]) ? body["ids"].map(String) : [];
      // Sample records are never sent to people.
      const all = listProductionDefects(dcfg.dataDir);
      const picked = ids.length ? all.filter((d) => ids.includes(d.id)) : all.slice(0, 10);
      if (ids.length && !picked.length) throw new HttpError(400, "There are no real defects to send. Sample records are not sent.");
      // The same mask as model calls: a secret blocks the send; private values are replaced.
      const masked = maskOutgoingForConfirm(JSON.stringify(buildTeamsDefectPayload({ recipientName, note, defects: picked })));
      if (!masked.ok) throw new HttpError(400, `Not sent: the message looks like it holds a secret (${masked.blocked.map((b) => b.kind).join(", ")}).`);
      const payload = JSON.parse(masked.text) as Record<string, unknown>;
      const webhookUrl = typeof body["webhookUrl"] === "string" ? body["webhookUrl"].trim() : "";
      if (body["confirmed"] === true && webhookUrl.startsWith("https://")) {
        let host: string;
        try { host = new URL(webhookUrl).host; } catch { throw new HttpError(400, "That webhook address is not valid."); }
        if (!confirmGate(res, body, { action: "teams", what: `Send ${picked.length} defect(s) to Microsoft Teams`, where: `the webhook on ${host}`, sends: payload })) return;
        const resp = await fetch(webhookUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
        if (!resp.ok) throw new HttpError(502, `Teams webhook returned HTTP ${resp.status}.`);
        const now = new Date().toISOString();
        for (const d of picked) updateDefectStatus(dcfg.dataDir, d.id, { status: "notified", sentTeamsAt: now });
        return json(res, 200, { ok: true, sent: true, count: picked.length, payload });
      }
      return json(res, 200, { ok: true, sent: false, preview: payload });
    }

    const defectMatch = /^\/api\/defects\/([^/]+)$/.exec(path);
    if (defectMatch && method === "PATCH") {
      const body = await readJson(req);
      const id = decodeURIComponent(defectMatch[1] || "");
      if (body["status"] !== undefined && !(DEFECT_STATUSES as readonly unknown[]).includes(body["status"])) throw new HttpError(400, "Unknown defect status.");
      const updated = updateDefectStatus(dcfg.dataDir, id, {
        status: body["status"] as DefectStatus | undefined,
        assignedTo: typeof body["assignedTo"] === "string" ? body["assignedTo"] : undefined,
        acknowledged: typeof body["acknowledged"] === "boolean" ? body["acknowledged"] : undefined,
        resolved: body["resolved"] === true ? true : undefined,
      });
      if (!updated) throw new HttpError(404, "Defect not found.");
      return json(res, 200, { defect: updated });
    }

    if (path === "/api/plugins" && method === "GET") {
      return json(res, 200, { plugins: listPlugins(dcfg.dataDir), team: listTeamMembers(dcfg.dataDir) });
    }

    const pluginMatch = /^\/api\/plugins\/([^/]+)$/.exec(path);
    if (pluginMatch && method === "PUT") {
      const body = await readJson(req);
      const id = decodeURIComponent(pluginMatch[1] || "") as PluginId;
      let endpoint = typeof body["endpoint"] === "string" ? body["endpoint"].trim() : undefined;
      if (id === "n8n" && endpoint) {
        try {
          endpoint = validateN8nEndpoint(endpoint);
        } catch (e) {
          throw new HttpError(400, e instanceof Error ? e.message : "Invalid n8n endpoint.");
        }
      }
      const updated = updatePlugin(dcfg.dataDir, id, {
        enabled: typeof body["enabled"] === "boolean" ? body["enabled"] : undefined,
        endpoint,
        scope: body["scope"] === "notify" || body["scope"] === "read_only" ? body["scope"] : undefined,
        hasCredential: typeof body["hasCredential"] === "boolean" ? body["hasCredential"] : undefined,
      });
      if (!updated) throw new HttpError(404, "Plugin not found.");
      return json(res, 200, { plugin: updated });
    }

    if (path === "/api/n8n/status" && method === "GET") {
      return json(res, 200, await getN8nStatus(dcfg.dataDir));
    }

    if (path === "/api/n8n/key" && method === "PUT") {
      const body = await readJson(req);
      const chk = validateApiKey(body["key"]);
      if (!chk.ok) throw new HttpError(400, chk.error);
      const keys = n8nKeyStore(dcfg.dataDir);
      await keys.set(chk.key);
      updatePlugin(dcfg.dataDir, "n8n", { hasCredential: true });
      return json(res, 200, { ok: true, ...(await getN8nStatus(dcfg.dataDir)) });
    }

    if (path === "/api/n8n/key" && method === "DELETE") {
      await n8nKeyStore(dcfg.dataDir).remove();
      updatePlugin(dcfg.dataDir, "n8n", { hasCredential: false });
      return json(res, 200, { ok: true, ...(await getN8nStatus(dcfg.dataDir)) });
    }

    if (path === "/api/n8n/workflows" && method === "GET") {
      try {
        return json(res, 200, { workflows: await n8nListWorkflows(dcfg.dataDir) });
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : "Could not list n8n workflows.");
      }
    }

    if (path === "/api/n8n/executions" && method === "GET") {
      try {
        const wfId = new URL(req.url ?? "/", "http://127.0.0.1").searchParams.get("workflowId") || undefined;
        return json(res, 200, { executions: await n8nListExecutions(dcfg.dataDir, wfId) });
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : "Could not list n8n executions.");
      }
    }

    if (path === "/api/n8n/trigger" && method === "POST") {
      const body = await readJson(req);
      const pathOrUrl = typeof body["pathOrUrl"] === "string" ? body["pathOrUrl"].trim() : "";
      if (!pathOrUrl) throw new HttpError(400, "pathOrUrl is required.");
      const payload =
        body["payload"] && typeof body["payload"] === "object" && !Array.isArray(body["payload"])
          ? (body["payload"] as Record<string, unknown>)
          : {};
      const reqMethod = body["method"] === "GET" ? "GET" : "POST";
      try {
        if (!confirmGate(res, body, { action: "n8n", what: "Trigger an n8n workflow", where: `${reqMethod ?? "POST"} webhook ${pathOrUrl} on your n8n server`, sends: payload ?? {} })) return;
        return json(res, 200, await n8nTriggerWebhook(dcfg.dataDir, { pathOrUrl, payload, method: reqMethod }));
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : "Could not trigger n8n webhook.");
      }
    }

    if (path === "/api/composio/status" && method === "GET") {
      return json(res, 200, await getComposioStatus(dcfg.dataDir));
    }

    if (path === "/api/composio/key" && method === "PUT") {
      const body = await readJson(req);
      const chk = validateApiKey(body["key"]);
      if (!chk.ok) throw new HttpError(400, chk.error);
      await composioKeyStore(dcfg.dataDir).set(chk.key);
      updatePlugin(dcfg.dataDir, "composio", { hasCredential: true });
      return json(res, 200, { ok: true, ...(await getComposioStatus(dcfg.dataDir)) });
    }

    if (path === "/api/composio/key" && method === "DELETE") {
      await composioKeyStore(dcfg.dataDir).remove();
      updatePlugin(dcfg.dataDir, "composio", { hasCredential: false });
      return json(res, 200, { ok: true, ...(await getComposioStatus(dcfg.dataDir)) });
    }

    if (path === "/api/composio/connections" && method === "GET") {
      try {
        return json(res, 200, { connections: await composioListConnections(dcfg.dataDir) });
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : "Could not list Composio connections.");
      }
    }

    if (path === "/api/composio/actions" && method === "GET") {
      try {
        const apps = new URL(req.url ?? "/", "http://127.0.0.1").searchParams.get("apps") || undefined;
        return json(res, 200, { actions: await composioListActions(dcfg.dataDir, { ...(apps ? { apps } : {}) }) });
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : "Could not list Composio actions.");
      }
    }

    if (path === "/api/composio/execute" && method === "POST") {
      const body = await readJson(req);
      const actionName = typeof body["actionName"] === "string" ? body["actionName"].trim() : "";
      if (!actionName) throw new HttpError(400, "actionName is required.");
      const params = body["params"] && typeof body["params"] === "object" && !Array.isArray(body["params"])
        ? (body["params"] as Record<string, unknown>)
        : {};
      try {
        if (!confirmGate(res, body, { action: "composio", what: `Run the Composio action ${actionName}`, where: "Composio and the app connected to it", sends: params ?? {} })) return;
        return json(res, 200, await composioExecuteAction(dcfg.dataDir, { actionName, params }));
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : "Could not execute Composio action.");
      }
    }

    if (path === "/api/mcp-hub/servers" && method === "GET") {
      return json(res, 200, { servers: listExternalMcpServers(dcfg.dataDir) });
    }

    if (path === "/api/mcp-hub/servers" && method === "POST") {
      const body = await readJson(req);
      const name = typeof body["name"] === "string" ? body["name"].trim() : "";
      const transport = body["transport"] === "http" || body["transport"] === "sse" ? body["transport"] : "stdio";
      const command = typeof body["command"] === "string" ? body["command"].trim() : undefined;
      const args = Array.isArray(body["args"]) ? body["args"].map(String) : undefined;
      const url = typeof body["url"] === "string" ? body["url"].trim() : undefined;
      try {
        const server = upsertExternalMcpServer(dcfg.dataDir, {
          ...(typeof body["id"] === "string" ? { id: body["id"] } : {}),
          name,
          transport,
          ...(command ? { command } : {}),
          ...(args ? { args } : {}),
          ...(url ? { url } : {}),
          enabled: body["enabled"] !== false,
        });
        return json(res, 201, { ok: true, server });
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : "Invalid MCP server configuration.");
      }
    }

    const mcpProbeMatch = /^\/api\/mcp-hub\/servers\/([a-z0-9-]+)\/probe$/.exec(path);
    if (mcpProbeMatch && method === "POST") {
      try {
        const server = await probeExternalMcpServer(dcfg.dataDir, mcpProbeMatch[1]!);
        return json(res, 200, { ok: true, server });
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : "Could not connect to MCP server.");
      }
    }

    const mcpDelMatch = /^\/api\/mcp-hub\/servers\/([a-z0-9-]+)$/.exec(path);
    if (mcpDelMatch && method === "DELETE") {
      if (listExternalMcpServers(dcfg.dataDir).find((x) => x.id === mcpDelMatch[1])?.hasAuth) await setMcpCredential(dcfg.dataDir, mcpDelMatch[1]!, null);
      if (!deleteExternalMcpServer(dcfg.dataDir, mcpDelMatch[1]!)) throw new HttpError(404, "MCP server not found.");
      return json(res, 200, { ok: true });
    }

    const mcpTagMatch = /^\/api\/mcp-hub\/servers\/([a-z0-9-]+)\/(access|credential)$/.exec(path);
    if (mcpTagMatch && mcpTagMatch[2] === "access" && method === "PUT") {
      const body = await readJson(req);
      const access = body["access"];
      if (access !== "read" && access !== "write") throw new HttpError(400, "access must be read or write.");
      const server = setMcpToolAccess(dcfg.dataDir, mcpTagMatch[1]!, typeof body["toolName"] === "string" ? body["toolName"] : "", access);
      if (!server) throw new HttpError(404, "No such server or tool.");
      return json(res, 200, { server });
    }
    if (mcpTagMatch && mcpTagMatch[2] === "credential" && (method === "PUT" || method === "DELETE")) {
      const token = method === "PUT" ? (await readJson(req))["token"] : null;
      if (method === "PUT" && typeof token !== "string") throw new HttpError(400, "Send the token as text.");
      try {
        const server = await setMcpCredential(dcfg.dataDir, mcpTagMatch[1]!, token as string | null);
        return json(res, 200, { server });
      } catch (e) {
        throw new HttpError(400, scrubForError(e instanceof Error ? e.message : "Could not save the credential.", [typeof token === "string" ? token : null]));
      }
    }

    if (path === "/api/mcp-hub/call" && method === "POST") {
      const body = await readJson(req);
      const serverId = typeof body["serverId"] === "string" ? body["serverId"].trim() : "";
      const toolName = typeof body["toolName"] === "string" ? body["toolName"].trim() : "";
      const args = body["args"] && typeof body["args"] === "object" && !Array.isArray(body["args"])
        ? (body["args"] as Record<string, unknown>)
        : {};
      if (!serverId || !toolName) throw new HttpError(400, "serverId and toolName are required.");
      try {
        const target = listExternalMcpServers(dcfg.dataDir).find((x) => x.id === serverId);
        if (!mcpToolIsReadOnly(dcfg.dataDir, serverId, toolName) && !confirmGate(res, body, {
          action: "mcp", what: `Call the tool ${toolName} (not marked read only)`,
          where: target ? `MCP server ${target.name}: ${target.url ?? [target.command, ...(target.args ?? [])].join(" ")}` : serverId, sends: args ?? {},
        })) return;
        return json(res, 200, { ok: true, result: await callExternalMcpTool(dcfg.dataDir, serverId, toolName, args) });
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : "External MCP tool call failed.");
      }
    }

    if (path === "/api/repo-library" && method === "GET") {
      return json(res, 200, { snapshots: listRepoLibrarySnapshots(dcfg.dataDir) });
    }

    if (path === "/api/repo-library/scan" && method === "POST") {
      const body = await readJson(req);
      const repoId = typeof body["repoId"] === "string" ? body["repoId"].trim() : "";
      const branch = typeof body["branch"] === "string" ? body["branch"].trim() : undefined;
      if (!repoId) throw new HttpError(400, "repoId is required.");
      if (body["stream"] === false) {
        try {
          return json(res, 200, { ok: true, snapshot: scanRepoBranchToLibrary(dcfg, { repoId, ...(branch ? { branch } : {}) }) });
        } catch (e) {
          throw new HttpError(400, e instanceof Error ? e.message : "Could not scan branch.");
        }
      }
      res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8" });
      try {
        const snapshot = scanRepoBranchToLibrary(
          dcfg,
          { repoId, ...(branch ? { branch } : {}) },
          (ev) => {
            if (ev.type !== "done") {
              res.write(JSON.stringify(ev) + "\n");
            }
          },
        );
        res.write(JSON.stringify({ type: "done", snapshot }) + "\n");
      } catch (e) {
        res.write(JSON.stringify({ type: "error", error: e instanceof Error ? e.message : "Could not scan branch." }) + "\n");
      }
      return void res.end();
    }

    if (path === "/api/repo-library/diff" && method === "POST") {
      const body = await readJson(req);
      const repoId = typeof body["repoId"] === "string" ? body["repoId"].trim() : "";
      const fromBranch = typeof body["fromBranch"] === "string" ? body["fromBranch"].trim() : "";
      const toBranch = typeof body["toBranch"] === "string" ? body["toBranch"].trim() : "";
      if (!repoId || !fromBranch || !toBranch) throw new HttpError(400, "repoId, fromBranch, and toBranch are required.");
      try {
        return json(res, 200, compareRepoBranches(dcfg, { repoId, fromBranch, toBranch }));
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : "Could not compare branches.");
      }
    }

    if (path === "/api/repo-library/ask" && method === "POST") {
      const body = await readJson(req);
      const id = typeof body["id"] === "string" ? body["id"].trim() : "";
      const question = typeof body["question"] === "string" ? body["question"].trim() : "";
      const useModel = body["useModel"] === true;
      if (!id || !question) throw new HttpError(400, "id and question are required.");
      try {
        const brain = useModel ? createBrain(dcfg) : null;
        return json(
          res,
          200,
          await askRepoLibrary(dcfg, {
            id,
            question,
            useModel,
            ...(brain ? { completeFn: brain.complete } : {}),
          }),
        );
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : "Could not query Repo Library.");
      }
    }

    if (path === "/api/repo-library/export-notebooklm" && method === "POST") {
      const body = await readJson(req);
      const snapshotId = typeof body["snapshotId"] === "string" ? body["snapshotId"].trim() : "";
      const compareBranch = typeof body["compareBranch"] === "string" ? body["compareBranch"].trim() : undefined;
      if (!snapshotId) throw new HttpError(400, "snapshotId is required.");
      try {
        return json(res, 200, buildNotebookLmSourcePack(dcfg, { snapshotId, ...(compareBranch ? { compareBranch } : {}) }));
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : "Could not build NotebookLM source pack.");
      }
    }

    const repoLibMatch = /^\/api\/repo-library\/([a-z0-9_-]+)$/.exec(path);
    if (repoLibMatch && method === "GET") {
      const snap = getRepoLibrarySnapshot(dcfg.dataDir, repoLibMatch[1]!);
      if (!snap) throw new HttpError(404, "Repo Library snapshot not found.");
      return json(res, 200, { snapshot: snap });
    }
    if (repoLibMatch && method === "DELETE") {
      if (!deleteRepoLibrarySnapshot(dcfg.dataDir, repoLibMatch[1]!)) throw new HttpError(404, "Repo Library snapshot not found.");
      return json(res, 200, { ok: true });
    }

    if (path === "/api/notebooklm/status" && method === "GET") {
      return json(res, 200, await getNotebookLmStatus(dcfg.dataDir));
    }

    if (path === "/api/notebooklm/key" && method === "PUT") {
      const body = await readJson(req);
      const endpoint = typeof body["endpoint"] === "string" ? body["endpoint"].trim() : "";
      if (endpoint) {
        try {
          updatePlugin(dcfg.dataDir, "notebooklm", { endpoint: validateNotebookLmEndpoint(endpoint) });
        } catch (e) {
          throw new HttpError(400, e instanceof Error ? e.message : "Invalid NotebookLM bridge URL.");
        }
      }
      if (body["key"] !== undefined && String(body["key"]).trim() !== "") {
        const chk = validateApiKey(body["key"]);
        if (!chk.ok) throw new HttpError(400, chk.error);
        await notebookLmKeyStore(dcfg.dataDir).set(chk.key);
        updatePlugin(dcfg.dataDir, "notebooklm", { hasCredential: true });
      }
      return json(res, 200, { ok: true, ...(await getNotebookLmStatus(dcfg.dataDir)) });
    }

    if (path === "/api/notebooklm/key" && method === "DELETE") {
      await notebookLmKeyStore(dcfg.dataDir).remove();
      updatePlugin(dcfg.dataDir, "notebooklm", { hasCredential: false });
      return json(res, 200, { ok: true, ...(await getNotebookLmStatus(dcfg.dataDir)) });
    }

    if (path === "/api/notebooklm/sync" && method === "POST") {
      const body = await readJson(req);
      const snapshotId = typeof body["snapshotId"] === "string" ? body["snapshotId"].trim() : "";
      const title = typeof body["title"] === "string" ? body["title"].trim() : undefined;
      const compareBranch = typeof body["compareBranch"] === "string" ? body["compareBranch"].trim() : undefined;
      if (!snapshotId) throw new HttpError(400, "snapshotId is required.");
      if (!confirmGate(res, body, { action: "notebooklm", what: "Send a repository source pack to NotebookLM", where: "your configured NotebookLM bridge", sends: { snapshotId, title, compareBranch, note: "The masked Markdown source pack of this snapshot" } })) return;
      try {
        return json(
          res,
          200,
          await syncSnapshotToNotebookLm(dcfg, {
            snapshotId,
            ...(title ? { title } : {}),
            ...(compareBranch ? { compareBranch } : {}),
          }),
        );
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : "Could not sync to NotebookLM.");
      }
    }

    if (path === "/api/knowledge-providers" && method === "GET") {
      return json(res, 200, { providers: await listKnowledgeProviders(dcfg.dataDir) });
    }

    if (path === "/api/knowledge-providers/custom" && method === "POST") {
      const body = await readJson(req);
      const name = typeof body["name"] === "string" ? body["name"].trim() : "";
      const endpoint = typeof body["endpoint"] === "string" ? body["endpoint"].trim() : "";
      const authHeader: KnowledgeAuthHeader =
        body["authHeader"] === "x-api-key" || body["authHeader"] === "none" ? body["authHeader"] : "bearer";
      try {
        const provider = await addCustomKnowledgeProvider(dcfg.dataDir, {
          name,
          endpoint,
          authHeader,
          ...(typeof body["tagline"] === "string" ? { tagline: body["tagline"] } : {}),
          ...(typeof body["description"] === "string" ? { description: body["description"] } : {}),
          ...(typeof body["workspaceId"] === "string" ? { workspaceId: body["workspaceId"] } : {}),
          ...(typeof body["apiKey"] === "string" && body["apiKey"].trim() ? { apiKey: body["apiKey"] } : {}),
        });
        return json(res, 201, { ok: true, provider });
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : "Could not add custom knowledge provider.");
      }
    }

    const kpDelCustomMatch = /^\/api\/knowledge-providers\/custom\/([a-z0-9-]+)$/.exec(path);
    if (kpDelCustomMatch && method === "DELETE") {
      try {
        if (!(await removeCustomKnowledgeProvider(dcfg.dataDir, kpDelCustomMatch[1]!))) {
          throw new HttpError(404, "Custom knowledge provider not found.");
        }
        return json(res, 200, { ok: true });
      } catch (e) {
        if (e instanceof HttpError) throw e;
        throw new HttpError(400, e instanceof Error ? e.message : "Could not remove custom provider.");
      }
    }

    const kpConfigMatch = /^\/api\/knowledge-providers\/([a-z0-9-]+)\/config$/.exec(path);
    if (kpConfigMatch && method === "PUT") {
      const body = await readJson(req);
      const authHeader: KnowledgeAuthHeader | undefined =
        body["authHeader"] === "x-api-key" || body["authHeader"] === "none" || body["authHeader"] === "bearer"
          ? body["authHeader"]
          : undefined;
      try {
        const provider = await configureKnowledgeProvider(dcfg.dataDir, kpConfigMatch[1]!, {
          ...(typeof body["enabled"] === "boolean" ? { enabled: body["enabled"] } : {}),
          ...(typeof body["endpoint"] === "string" ? { endpoint: body["endpoint"] } : {}),
          ...(typeof body["workspaceId"] === "string" ? { workspaceId: body["workspaceId"] } : {}),
          ...(authHeader ? { authHeader } : {}),
          ...(typeof body["apiKey"] === "string" && body["apiKey"].trim() ? { apiKey: body["apiKey"] } : {}),
        });
        return json(res, 200, { ok: true, provider });
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : "Could not save provider settings.");
      }
    }

    const kpKeyDelMatch = /^\/api\/knowledge-providers\/([a-z0-9-]+)\/key$/.exec(path);
    if (kpKeyDelMatch && method === "DELETE") {
      await removeKnowledgeProviderKey(dcfg.dataDir, kpKeyDelMatch[1]!);
      return json(res, 200, { ok: true });
    }

    const kpExportMatch = /^\/api\/knowledge-providers\/([a-z0-9-]+)\/export-bundle$/.exec(path);
    if (kpExportMatch && method === "POST") {
      const body = await readJson(req);
      const snapshotId = typeof body["snapshotId"] === "string" ? body["snapshotId"].trim() : "";
      const compareBranch = typeof body["compareBranch"] === "string" ? body["compareBranch"].trim() : undefined;
      if (!snapshotId) throw new HttpError(400, "snapshotId is required.");
      try {
        if (kpExportMatch[1] === "notebooklm") {
          return json(res, 200, buildNotebookLmSourcePack(dcfg, { snapshotId, ...(compareBranch ? { compareBranch } : {}) }));
        }
        return json(res, 200, buildRepomixAiBundle(dcfg, { snapshotId, ...(compareBranch ? { compareBranch } : {}) }));
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : "Could not export bundle.");
      }
    }

    const kpSyncMatch = /^\/api\/knowledge-providers\/([a-z0-9-]+)\/sync$/.exec(path);
    if (kpSyncMatch && method === "POST") {
      const body = await readJson(req);
      const snapshotId = typeof body["snapshotId"] === "string" ? body["snapshotId"].trim() : "";
      const title = typeof body["title"] === "string" ? body["title"].trim() : undefined;
      const compareBranch = typeof body["compareBranch"] === "string" ? body["compareBranch"].trim() : undefined;
      if (!snapshotId) throw new HttpError(400, "snapshotId is required.");
      if (kpSyncMatch[1] !== "repomix-bundle" && !confirmGate(res, body, { action: `knowledge:${kpSyncMatch[1]}`, what: "Send a repository snapshot to a knowledge provider", where: `the provider ${kpSyncMatch[1]} as configured under Plugins`, sends: { snapshotId, title, compareBranch, note: "The masked content of this snapshot" } })) return;
      try {
        return json(
          res,
          200,
          await syncSnapshotToKnowledgeProvider(dcfg, kpSyncMatch[1]!, {
            snapshotId,
            ...(title ? { title } : {}),
            ...(compareBranch ? { compareBranch } : {}),
          }),
        );
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : "Could not sync to community provider.");
      }
    }

    if (path === "/api/team" && method === "POST") {
      const body = await readJson(req);
      const name = typeof body["name"] === "string" ? body["name"].trim() : "";
      if (!name) throw new HttpError(400, "Engineer name is required.");
      const member = upsertTeamMember(dcfg.dataDir, {
        id: typeof body["id"] === "string" ? body["id"] : undefined,
        name,
        email: typeof body["email"] === "string" ? body["email"] : "",
        gitAlias: typeof body["gitAlias"] === "string" ? body["gitAlias"] : "",
        role: typeof body["role"] === "string" ? body["role"] : "Engineer",
        teamsWebhookOrId: typeof body["teamsWebhookOrId"] === "string" ? body["teamsWebhookOrId"] : "",
      });
      return json(res, 200, { member });
    }

    const teamMatch = /^\/api\/team\/([^/]+)$/.exec(path);
    if (teamMatch && method === "DELETE") {
      const id = decodeURIComponent(teamMatch[1] || "");
      return json(res, 200, { removed: removeTeamMember(dcfg.dataDir, id) });
    }

    if (path === "/api/qa/full" && method === "GET") {
      return json(res, 200, { runs: listFullQaRuns(dcfg.dataDir) });
    }
    if (path === "/api/qa/full/run" && method === "POST") {
      const body = await readJson(req);
      const app = typeof body["app"] === "string" ? body["app"].trim() : "";
      const serverId = typeof body["serverId"] === "string" ? body["serverId"].trim() : undefined;
      const apiUrl = typeof body["apiUrl"] === "string" ? body["apiUrl"].trim() : undefined;
      const seed = typeof body["seed"] === "number" && Number.isFinite(body["seed"]) ? body["seed"] : undefined;
      if (!app && !serverId) throw new HttpError(400, "app or serverId is required.");
      if (!lock.tryAcquire("full-qa")) throw new HttpError(409, `${lock.running ?? "Another heavy job"} is still running.`);
      const ctrl = new AbortController();
      res.on("close", () => { if (!res.writableEnded) ctrl.abort(); });
      res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8" });
      try {
        const run = await runFullAppQa(
          dcfg,
          {
            app: app || serverId!,
            ...(serverId ? { serverId } : {}),
            ...(apiUrl ? { apiUrl } : {}),
            ...(seed !== undefined ? { seed } : {}),
            signal: ctrl.signal,
            onProgress: (event) => {
              if (!res.writableEnded) {
                res.write(JSON.stringify(event.kind === "done" ? { kind: "done", result: compactFullQa(event.result) } : event) + "\n");
              }
            },
          },
          deps.fullQa ?? {},
        );
        if (!res.writableEnded) res.write(JSON.stringify({ kind: "complete", summary: fullQaSummary(run) }) + "\n");
      } catch (e) {
        if (!res.writableEnded) {
          res.write(JSON.stringify({ kind: "error", error: e instanceof FullQaBusy ? e.message : (e instanceof Error ? e.message : "Full QA failed.") }) + "\n");
        }
      } finally {
        lock.release();
      }
      return void res.end();
    }
    // One failure explained from the saved run and a read-only code search; /ai asks the model, only on request.
    const fullFail = /^\/api\/qa\/full\/([^/]+)\/failures\/([A-Za-z0-9_-]{1,40})(\/ai)?$/.exec(path);
    if (fullFail && method === (fullFail[3] ? "POST" : "GET")) {
      const run = getFullQaRun(dcfg.dataDir, fullFail[1]!);
      const insight = run ? explainFailure(dcfg, run, fullFail[2]!) : null;
      if (!run || !insight) throw new HttpError(404, "No such Full QA failure.");
      if (!fullFail[3]) return json(res, 200, { insight });
      try {
        return json(res, 200, { answer: await askAiAboutFailure(deps.complete, run, fullFail[2]!, insight) });
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message.split("\n")[0]! : "The AI could not answer.");
      }
    }
    const fullRun = /^\/api\/qa\/full\/([^/]+)$/.exec(path);
    if (fullRun && method === "GET") {
      const run = getFullQaRun(dcfg.dataDir, fullRun[1]!);
      if (!run) throw new HttpError(404, "No such Full QA run.");
      return json(res, 200, { run });
    }

    if (path === "/api/qa/artifact" && method === "GET") {
      const p = new URL(req.url ?? "/", "http://x").searchParams.get("path") ?? "";
      const hit = safeQaScreenshotPath(dcfg, p);
      if (!hit) throw new HttpError(404, "No such QA artifact.");
      const ext = hit.toLowerCase();
      const type = ext.endsWith(".jpg") || ext.endsWith(".jpeg") ? "image/jpeg" : ext.endsWith(".webp") ? "image/webp" : "image/png";
      res.writeHead(200, { "Content-Type": type });
      return void res.end(readFileSync(hit));
    }

    if (path === "/api/qa/app-mcp/suites" && method === "GET") {
      return json(res, 200, {
        suites: listAppQaSuites(dcfg.dataDir),
        servers: listExternalMcpServers(dcfg.dataDir),
      });
    }

    if (path === "/api/qa/app-mcp/suites" && method === "POST") {
      const body = await readJson(req);
      try {
        const suite = upsertAppQaSuite(dcfg.dataDir, {
          ...(typeof body["id"] === "string" ? { id: body["id"] } : {}),
          name: typeof body["name"] === "string" ? body["name"] : "",
          ...(typeof body["description"] === "string" ? { description: body["description"] } : {}),
          serverId: typeof body["serverId"] === "string" ? body["serverId"] : "",
          ...(typeof body["appUrl"] === "string" ? { appUrl: body["appUrl"] } : {}),
          ...(body["selectors"] && typeof body["selectors"] === "object" && !Array.isArray(body["selectors"])
            ? { selectors: body["selectors"] as Record<string, string> }
            : {}),
          steps: Array.isArray(body["steps"]) ? (body["steps"] as AppQaStep[]) : [],
        });
        return json(res, 201, { ok: true, suite });
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : "Invalid QA suite.");
      }
    }

    const appQaDelMatch = /^\/api\/qa\/app-mcp\/suites\/([a-z0-9_-]+)$/.exec(path);
    if (appQaDelMatch && method === "DELETE") {
      if (!deleteAppQaSuite(dcfg.dataDir, appQaDelMatch[1]!)) throw new HttpError(404, "QA suite not found.");
      return json(res, 200, { ok: true });
    }

    if (path === "/api/qa/app-mcp/connect" && method === "POST") {
      const body = await readJson(req);
      const name = typeof body["name"] === "string" ? body["name"].trim() : "Target App MCP";
      const transport = body["transport"] === "http" || body["transport"] === "sse" ? body["transport"] : "http";
      const url = typeof body["url"] === "string" ? body["url"].trim() : undefined;
      const command = typeof body["command"] === "string" ? body["command"].trim() : undefined;
      const args = Array.isArray(body["args"]) ? body["args"].map(String) : undefined;
      try {
        const saved = upsertExternalMcpServer(dcfg.dataDir, {
          ...(typeof body["id"] === "string" ? { id: body["id"] } : {}),
          name,
          transport,
          ...(url ? { url } : {}),
          ...(command ? { command } : {}),
          ...(args ? { args } : {}),
          enabled: true,
        });
        const probed = await probeExternalMcpServer(dcfg.dataDir, saved.id);
        return json(res, 200, { ok: true, server: probed });
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : "Could not connect to target app MCP server.");
      }
    }

    if (path === "/api/qa/app-mcp/run" && method === "POST") {
      const body = await readJson(req);
      const suiteId = typeof body["suiteId"] === "string" ? body["suiteId"].trim() : undefined;
      const inlineSuite = body["suite"] && typeof body["suite"] === "object"
        ? (body["suite"] as { name: string; serverId: string; selectors?: Record<string, string>; steps: AppQaStep[] })
        : undefined;
      const runInput = {
        ...(suiteId ? { suiteId } : {}),
        ...(inlineSuite ? { suite: { ...inlineSuite, description: "", selectors: inlineSuite.selectors ?? {} } } : {}),
      };
      if (!confirmGate(res, body, { action: "app-mcp-run", what: "Run a UI test suite that clicks and types in the target app", where: "the connected target app", sends: runInput })) return;
      if (body["stream"] === false) {
        try {
          return json(res, 200, await runAppMcpQaSuite(dcfg, runInput));
        } catch (e) {
          throw new HttpError(400, e instanceof Error ? e.message : "QA suite run failed.");
        }
      }
      res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8" });
      try {
        await runAppMcpQaSuite(
          dcfg,
          runInput,
          { onProgress: (ev) => res.write(JSON.stringify(ev) + "\n") },
        );
      } catch (e) {
        res.write(JSON.stringify({ type: "error", error: e instanceof Error ? e.message : "QA suite run failed." }) + "\n");
      }
      return void res.end();
    }

    if (path === "/api/qa/app-mcp/autonomous" && method === "POST") {
      const body = await readJson(req);
      const serverId = typeof body["serverId"] === "string" ? body["serverId"].trim() : "";
      const goal = typeof body["goal"] === "string" ? body["goal"].trim() : undefined;
      const maxSteps = typeof body["maxSteps"] === "number" ? body["maxSteps"] : undefined;
      const useModel = body["useModel"] === true;
      const safeMode = body["safeMode"] !== false;
      const includeInputs = body["includeInputs"] !== false;
      const checkDiagnostics = body["checkDiagnostics"] !== false;
      const captureScreenshots = body["captureScreenshots"] !== false;
      if (!serverId) throw new HttpError(400, "serverId is required.");
      if (!confirmGate(res, body, { action: "app-mcp-autonomous", what: "Let REO click through the target app on its own", where: `the target app server ${listExternalMcpServers(dcfg.dataDir).find((x) => x.id === serverId)?.name ?? serverId}`, sends: { goal, maxSteps, safeMode, includeInputs, useModel } })) return;
      const ctrl = new AbortController();
      res.on("close", () => { if (!res.writableEnded) ctrl.abort(); });
      res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8" });
      try {
        const brain = useModel ? createBrain(dcfg) : null;
        await autonomousAppMcpExplore(
          dcfg,
          {
            serverId,
            ...(goal ? { goal } : {}),
            ...(maxSteps ? { maxSteps } : {}),
            useModel,
            safeMode,
            includeInputs,
            checkDiagnostics,
            captureScreenshots,
            ...(brain ? { completeFn: brain.complete } : {}),
          },
          { onProgress: (ev) => { if (!res.writableEnded) res.write(JSON.stringify(ev) + "\n"); }, signal: ctrl.signal },
        );
      } catch (e) {
        if (!res.writableEnded) {
          res.write(JSON.stringify({ type: "error", error: e instanceof Error ? e.message : "Autonomous QA failed." }) + "\n");
        }
      }
      return void res.end();
    }

    throw new HttpError(404, "Not found.");
  }

  const server = createServer((req, res) => {
    const h = (): void => {
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Content-Security-Policy", CSP);
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Referrer-Policy", "no-referrer");
      res.setHeader("X-Frame-Options", "DENY");
    };
    h();
    const fail = (status: number, message: string): void => json(res, status, { error: message });

    void (async () => {
      try {
        const portNum = req.socket.localPort ?? 0;
        const hosts = [`127.0.0.1:${portNum}`, `localhost:${portNum}`];
        const host = req.headers.host ?? "";
        if (!hosts.includes(host)) return fail(403, "Wrong host.");
        const origin = req.headers.origin;
        if (origin !== undefined && origin !== `http://${host}`) return fail(403, "Wrong origin.");

        const url = new URL(req.url ?? "/", `http://${host}`);
        const method = req.method ?? "GET";
        const supplied = url.searchParams.get("t");
        // The desktop shell opens "/landing.html?t=<token>" and a browser window opens "/?t=<token>". Both mean
        // the same thing: pair this browser, then show the app at "/". A wrong or old token is not an error page
        // of its own: it falls through to the normal pairing rules below (friendly page, never raw JSON).
        const isEntry = url.pathname === "/" || url.pathname === "/landing.html";
        if (method === "GET" && isEntry && supplied !== null && safeEqual(supplied, deps.token)) {
          res.writeHead(302, {
            "Set-Cookie": `${COOKIE_NAME}=${deps.token}; HttpOnly; SameSite=Strict; Path=/`,
            Location: "/",
          });
          return void res.end();
        }
        const cookie = cookieValue(req.headers.cookie, COOKIE_NAME);
        const paired = cookie !== null && safeEqual(cookie, deps.token);
        if (!paired && method === "GET" && PUBLIC_FILES.has(url.pathname)) {
          const pub = STATIC_FILES[url.pathname];
          const found = pub && [uiDir, PUBLIC_SOURCE_DIR].map((dir) => join(dir, pub.file)).find((f) => existsSync(f));
          if (pub && found) {
            res.writeHead(200, { "Content-Type": pub.type });
            return void res.end(readFileSync(found));
          }
        }
        if (!paired && method === "GET" && (isEntry || url.pathname === "/pair")) {
          // Pairing without a token link. A browser sends Sec-Fetch-* headers that a web page on another
          // site cannot forge: "none" means the person typed or bookmarked the address, "same-origin" with
          // user activation means they pressed the button on our own page. Anything else gets the plain page.
          const h = (n: string): string | undefined => { const v = req.headers[n]; return Array.isArray(v) ? v[0] : v; };
          const typed = isEntry && h("sec-fetch-site") === "none" && h("sec-fetch-mode") === "navigate" && (h("sec-fetch-dest") ?? "document") === "document";
          const pressed = url.pathname === "/pair" && h("sec-fetch-site") === "same-origin" && h("sec-fetch-mode") === "navigate" && h("sec-fetch-user") === "?1";
          if (typed || pressed) {
            res.writeHead(302, { "Set-Cookie": `${COOKIE_NAME}=${deps.token}; HttpOnly; SameSite=Strict; Path=/`, Location: "/" });
            return void res.end();
          }
          res.setHeader("X-Frame-Options", "DENY");
          res.writeHead(401, { "Content-Type": "text/html; charset=utf-8" });
          return void res.end(PAIR_PAGE);
        }
        if (!paired) {
          // Page navigations get the friendly page; only API and fetch calls get JSON.
          const dest = req.headers["sec-fetch-dest"];
          const accept = String(req.headers["accept"] ?? "");
          const navigation = !url.pathname.startsWith("/api/") && method === "GET" && (dest === "document" || dest === "iframe" || (dest === undefined && accept.includes("text/html")));
          if (navigation) {
            res.setHeader("X-Frame-Options", "DENY");
            res.writeHead(401, { "Content-Type": "text/html; charset=utf-8" });
            return void res.end(PAIR_PAGE);
          }
          return fail(401, "Open Guard from its own window.");
        }
        if (url.pathname === "/landing.html") {
          res.writeHead(302, { Location: "/" });
          return void res.end();
        }
        if (url.pathname === "/pair") {
          res.writeHead(302, { Location: "/" });
          return void res.end();
        }

        if (url.pathname.startsWith("/api/")) return await api(req, res, url.pathname, method);

        const liveMatch = /^\/live\/([a-zA-Z0-9._-]+)$/.exec(url.pathname);
        if (liveMatch && method === "GET") {
          const displayId = url.searchParams.get("display") || undefined;
          const html = renderLivePageDocument(cfg.dataDir, liveMatch[1]!, { mode: "standalone", ...(displayId ? { displayId } : {}) });
          if (!html) return fail(404, "Live page not found.");
          res.writeHead(200, {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Security-Policy": "default-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'",
          });
          return void res.end(html);
        }

        if (url.pathname === "/" && (method === "GET" || method === "HEAD") && !existsSync(join(uiDir, "index.html"))) {
          res.writeHead(503, { "Content-Type": "text/html; charset=utf-8", "Retry-After": "3" });
          return void res.end(method === "HEAD" ? undefined : BUILDING_PAGE);
        }
        const entry = STATIC_FILES[url.pathname];
        if (entry && (method === "GET" || method === "HEAD")) {
          // The pair and building pages' assets also come from the source folder when there is no build.
          const dirs = PUBLIC_FILES.has(url.pathname) ? [uiDir, PUBLIC_SOURCE_DIR] : [uiDir];
          const file = dirs.map((dir) => join(dir, entry.file)).find((f) => existsSync(f));
          if (!file) return fail(404, "Not found.");
          res.writeHead(200, { "Content-Type": entry.type });
          return void res.end(method === "HEAD" ? undefined : readFileSync(file));
        }
        const assetMatch = /^\/assets\/([A-Za-z0-9._-]+)$/.exec(url.pathname);
        if (assetMatch && (method === "GET" || method === "HEAD")) {
          const name = assetMatch[1] ?? "";
          const file = join(uiDir, "assets", name);
          if (!existsSync(file)) return fail(404, "Not found.");
          const lower = name.toLowerCase();
          const type = lower.endsWith(".js")
            ? "text/javascript; charset=utf-8"
            : lower.endsWith(".css")
              ? "text/css; charset=utf-8"
              : lower.endsWith(".svg")
                ? "image/svg+xml"
                : lower.endsWith(".png")
                  ? "image/png"
                  : lower.endsWith(".woff2")
                    ? "font/woff2"
                    : "application/octet-stream";
          res.writeHead(200, { "Content-Type": type });
          return void res.end(method === "HEAD" ? undefined : readFileSync(file));
        }
        return fail(404, "Not found.");
      } catch (e) {
        if (res.headersSent) return void res.end();
        if (e instanceof HttpError) {
          if (e.status === 413) res.setHeader("Connection", "close");
          return fail(e.status, e.message);
        }
        return fail(500, "Something went wrong in Guard.");
      }
    })();
  });
  // Close the index handle with the server.
  server.on("close", () => { try { cached?.db.close(); } catch { /* already closed */ } cached = null; });
  // Closing the server stops every mission and declines every waiting card.
  server.on("close", () => { missions.cancelAll(); approvals.declineAll(); scheduler.stop(); });
  server.on("listening", () => scheduler.start());
  return server;
}
