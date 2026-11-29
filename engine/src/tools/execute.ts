// Unified dispatcher for executing SPIL REO's Wave 1-3 QA, QE, Security, Visual, A11y, and API tools.

import type { GuardConfig } from "../types.ts";
import { ConfirmationRequired, toolNeedsConfirmation } from "../safety/confirm.ts";
import { composioExecuteAction, composioListConnections } from "../plugins/composio.ts";
import { callExternalMcpTool } from "../plugins/mcp-hub.ts";
import { buildNotebookLmSourcePack, syncSnapshotToNotebookLm } from "../plugins/notebooklm.ts";
import { buildRepomixAiBundle, syncSnapshotToKnowledgeProvider } from "../plugins/knowledge-providers.ts";
import { autonomousAppMcpExplore, runAppMcpQaSuite } from "../qa/app-mcp-qa.ts";
import { fullQaRunReport, fullQaRunStatus } from "../qa/full-qa-readonly.ts";
import { askRepoLibrary, compareRepoBranches, scanRepoBranchToLibrary } from "../library/repo-library.ts";
import { apiHurlRunner, apiSchemathesisFuzz, qaK6SmokeLoad } from "../qa/api_and_load.ts";
import { secDependencyCves, secGitleaksHistory, secNucleiLocal, secSemgrepScan } from "../qa/devsecops_suite.ts";
import { qaA11yTreeSnapshot, qaAxeAudit, qaLighthouseBudget, qaVisionGroundScreen, qaVisualDiff } from "../qa/visual_and_a11y.ts";
import { qeArchBoundaries, qeDeadCodeScan, qeMutationScore, reviewAstGrep } from "../qe/tier0_suite.ts";
import {
  ackLiveAction,
  createLivePage,
  getLivePage,
  getLivePageTemplate,
  listLiveActions,
  listLiveDisplays,
  patchLivePageState,
  pushPageToDisplays,
  sayOnLivePage,
  updateLivePage,
} from "../live-pages/store.ts";

const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const bool = (v: unknown): boolean | undefined => (typeof v === "boolean" ? v : undefined);
const plainObj = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;

function runLivePageCreate(dataDir: string, args: Record<string, unknown>) {
  const id = str(args["id"]);
  const title = str(args["title"]);
  const templateId = str(args["templateId"]);
  const html = typeof args["html"] === "string" ? args["html"] : undefined;
  const displayId = str(args["displayId"]);
  const state = args["state"] !== undefined ? plainObj(args["state"]) : undefined;
  if (args["state"] !== undefined && !state) {
    throw new Error("state must be a plain object.");
  }
  if (displayId) {
    if (!/^[a-z0-9][a-z0-9_-]{0,79}$/i.test(displayId)) {
      throw new Error("Invalid displayId: must match /^[a-z0-9][a-z0-9_-]{0,79}$/i.");
    }
    if (!listLiveDisplays(dataDir).some((d) => d.id === displayId)) {
      throw new Error(`Live display "${displayId}" not found.`);
    }
  }
  const existing = id ? getLivePage(dataDir, id) : null;
  let nextHtml = html;
  if (existing && templateId && nextHtml === undefined && existing.templateId !== templateId) {
    const tpl = getLivePageTemplate(templateId);
    if (!tpl) throw new Error(`Unknown live page template "${templateId}".`);
    nextHtml = tpl.html;
  }
  const page = existing
    ? updateLivePage(dataDir, existing.id, {
        ...(title ? { title } : {}),
        ...(templateId ? { templateId } : {}),
        ...(nextHtml !== undefined ? { html: nextHtml } : {}),
        ...(state !== undefined ? { state } : {}),
      })
    : createLivePage(dataDir, {
        ...(id ? { id } : {}),
        ...(title ? { title } : {}),
        ...(templateId ? { templateId } : {}),
        ...(html !== undefined ? { html } : {}),
        ...(state !== undefined ? { state } : {}),
      });
  if (!page) throw new Error(`Live page "${id}" not found.`);
  if (displayId) {
    pushPageToDisplays(dataDir, page.id, { displayId });
  }
  const renderPath = `/api/live-pages/${encodeURIComponent(page.id)}/render${
    displayId ? `?displayId=${encodeURIComponent(displayId)}` : ""
  }`;
  return { page, renderPath };
}

export async function executeReoTool(
  cfg: GuardConfig,
  toolId: string,
  args: Record<string, unknown> = {},
  /** `confirmed` is set only by an HTTP route that has just consumed the owner's one-time confirmation. */
  opts: { confirmed?: boolean } = {},
): Promise<unknown> {
  // A composite is judged step by step; everything else is checked here, whoever calls.
  if (!opts.confirmed && !toolId.startsWith("reo_") && toolNeedsConfirmation(cfg.dataDir, toolId, args)) throw new ConfirmationRequired(toolId);
  switch (toolId) {
    case "qa_a11y_tree_snapshot":
      return qaA11yTreeSnapshot(cfg, {
        ...(str(args["url"]) ? { url: str(args["url"]) } : {}),
        ...(typeof args["html"] === "string" ? { html: args["html"] } : {}),
      });
    case "qa_vision_ground_screen":
      return qaVisionGroundScreen(cfg, {
        ...(str(args["imagePath"]) ? { imagePath: str(args["imagePath"]) } : {}),
        ...(typeof args["html"] === "string" ? { html: args["html"] } : {}),
        ...(str(args["windowTitle"]) ? { windowTitle: str(args["windowTitle"]) } : {}),
      });
    case "qa_visual_diff":
      return qaVisualDiff(cfg, {
        baselinePath: str(args["baselinePath"]) ?? "",
        currentPath: str(args["currentPath"]) ?? "",
        ...(num(args["thresholdPct"]) !== undefined ? { thresholdPct: num(args["thresholdPct"]) } : {}),
      });
    case "qa_axe_audit":
      return qaAxeAudit(cfg, {
        ...(str(args["url"]) ? { url: str(args["url"]) } : {}),
        ...(typeof args["html"] === "string" ? { html: args["html"] } : {}),
        ...(bool(args["recordDefects"]) !== undefined ? { recordDefects: bool(args["recordDefects"]) } : {}),
      });
    case "qa_lighthouse_budget":
      return qaLighthouseBudget(cfg, {
        url: str(args["url"]) ?? "",
        ...(num(args["maxTtfbMs"]) !== undefined ? { maxTtfbMs: num(args["maxTtfbMs"]) } : {}),
        ...(num(args["maxHtmlKb"]) !== undefined ? { maxHtmlKb: num(args["maxHtmlKb"]) } : {}),
      });
    case "review_ast_grep":
      return reviewAstGrep(cfg, {
        ...(str(args["repo"]) ? { repo: str(args["repo"]) } : {}),
        ...(str(args["targetDir"]) ? { targetDir: str(args["targetDir"]) } : {}),
        ...(str(args["pattern"]) ? { pattern: str(args["pattern"]) } : {}),
      });
    case "qe_dead_code_scan":
      return qeDeadCodeScan(cfg, {
        ...(str(args["repo"]) ? { repo: str(args["repo"]) } : {}),
        ...(str(args["targetDir"]) ? { targetDir: str(args["targetDir"]) } : {}),
      });
    case "qe_arch_boundaries":
      return qeArchBoundaries(cfg, {
        ...(str(args["repo"]) ? { repo: str(args["repo"]) } : {}),
        ...(str(args["targetDir"]) ? { targetDir: str(args["targetDir"]) } : {}),
      });
    case "qe_mutation_score":
      return qeMutationScore(cfg, {
        ...(str(args["repo"]) ? { repo: str(args["repo"]) } : {}),
        ...(str(args["targetDir"]) ? { targetDir: str(args["targetDir"]) } : {}),
        ...(Array.isArray(args["files"]) ? { files: args["files"].map(String) } : {}),
      });
    case "sec_semgrep_scan":
      return secSemgrepScan(cfg, {
        ...(str(args["repo"]) ? { repo: str(args["repo"]) } : {}),
        ...(str(args["targetDir"]) ? { targetDir: str(args["targetDir"]) } : {}),
        ...(typeof args["sarifJson"] === "string" ? { sarifJson: args["sarifJson"] } : {}),
        ...(bool(args["recordDefects"]) !== undefined ? { recordDefects: bool(args["recordDefects"]) } : {}),
      });
    case "sec_gitleaks_history":
      return secGitleaksHistory(cfg, {
        ...(str(args["repo"]) ? { repo: str(args["repo"]) } : {}),
        ...(str(args["targetDir"]) ? { targetDir: str(args["targetDir"]) } : {}),
        ...(num(args["maxCommits"]) !== undefined ? { maxCommits: num(args["maxCommits"]) } : {}),
      });
    case "sec_dependency_cves":
      return secDependencyCves(cfg, {
        ...(str(args["repo"]) ? { repo: str(args["repo"]) } : {}),
        ...(str(args["targetDir"]) ? { targetDir: str(args["targetDir"]) } : {}),
        ...(bool(args["recordDefects"]) !== undefined ? { recordDefects: bool(args["recordDefects"]) } : {}),
      });
    case "sec_nuclei_local":
      return secNucleiLocal(cfg, {
        baseUrl: str(args["baseUrl"]) ?? "",
      });
    case "api_schemathesis_fuzz":
      return apiSchemathesisFuzz(cfg, {
        baseUrl: str(args["baseUrl"]) ?? "",
        specText: typeof args["specText"] === "string" ? args["specText"] : "",
        ...(num(args["maxExamples"]) !== undefined ? { maxExamples: num(args["maxExamples"]) } : {}),
      });
    case "api_hurl_runner":
      return apiHurlRunner(cfg, {
        ...(str(args["baseUrl"]) ? { baseUrl: str(args["baseUrl"]) } : {}),
        hurlText: typeof args["hurlText"] === "string" ? args["hurlText"] : "",
      });
    case "qa_k6_smoke_load":
      return qaK6SmokeLoad(cfg, {
        url: str(args["url"]) ?? "",
        ...(num(args["vus"]) !== undefined ? { vus: num(args["vus"]) } : {}),
        ...(num(args["durationSeconds"]) !== undefined ? { durationSeconds: num(args["durationSeconds"]) } : {}),
        ...(num(args["p95BudgetMs"]) !== undefined ? { p95BudgetMs: num(args["p95BudgetMs"]) } : {}),
      });
    case "composio_list_connections":
      return composioListConnections(cfg.dataDir);
    case "composio_execute_action":
      return composioExecuteAction(cfg.dataDir, {
        actionName: str(args["actionName"]) ?? "",
        ...(str(args["entityId"]) ? { entityId: str(args["entityId"]) } : {}),
        ...(str(args["connectedAccountId"]) ? { connectedAccountId: str(args["connectedAccountId"]) } : {}),
        ...(args["params"] && typeof args["params"] === "object" ? { params: args["params"] as Record<string, unknown> } : {}),
      });
    case "mcp_hub_call_tool":
      return callExternalMcpTool(
        cfg.dataDir,
        str(args["serverId"]) ?? "",
        str(args["toolName"]) ?? "",
        args["args"] && typeof args["args"] === "object" ? (args["args"] as Record<string, unknown>) : {},
      );
    case "repo_library_scan":
      return scanRepoBranchToLibrary(cfg, {
        repoId: str(args["repoId"]) ?? "",
        ...(str(args["branch"]) ? { branch: str(args["branch"]) } : {}),
      });
    case "repo_library_query":
      return askRepoLibrary(cfg, {
        id: str(args["snapshotId"]) ?? "",
        question: str(args["question"]) ?? "",
      });
    case "repo_branch_delta":
      return compareRepoBranches(cfg, {
        repoId: str(args["repoId"]) ?? "",
        fromBranch: str(args["fromBranch"]) ?? "main",
        toBranch: str(args["toBranch"]) ?? "HEAD",
      });
    case "notebooklm_sync": {
      const snapshotId = str(args["snapshotId"]) ?? "";
      const compareBranch = str(args["compareBranch"]);
      const title = str(args["title"]);
      if (bool(args["syncRemote"])) {
        return syncSnapshotToNotebookLm(cfg, {
          snapshotId,
          ...(title ? { title } : {}),
          ...(compareBranch ? { compareBranch } : {}),
        });
      }
      return buildNotebookLmSourcePack(cfg, {
        snapshotId,
        ...(compareBranch ? { compareBranch } : {}),
      });
    }
    case "knowledge_provider_sync": {
      const providerId = str(args["providerId"]) ?? "repomix-bundle";
      const snapshotId = str(args["snapshotId"]) ?? "";
      const compareBranch = str(args["compareBranch"]);
      const title = str(args["title"]);
      if (providerId === "repomix-bundle" || bool(args["bundleOnly"])) {
        return buildRepomixAiBundle(cfg, {
          snapshotId,
          ...(compareBranch ? { compareBranch } : {}),
        });
      }
      return syncSnapshotToKnowledgeProvider(cfg, providerId, {
        snapshotId,
        ...(title ? { title } : {}),
        ...(compareBranch ? { compareBranch } : {}),
      });
    }
    case "qa_app_mcp_run_suite":
      return runAppMcpQaSuite(cfg, {
        ...(str(args["suiteId"]) ? { suiteId: str(args["suiteId"]) } : {}),
        recordDefects: bool(args["recordDefects"]) !== false,
      });
    case "qa_full_run_status":
      return fullQaRunStatus(cfg.dataDir);
    case "qa_full_run_report":
      return fullQaRunReport(cfg.dataDir, args["runId"]);
    case "qa_app_mcp_autonomous_explore":
      return autonomousAppMcpExplore(cfg, {
        serverId: str(args["serverId"]) ?? "",
        ...(str(args["goal"]) ? { goal: str(args["goal"]) } : {}),
        ...(num(args["maxSteps"]) !== undefined ? { maxSteps: num(args["maxSteps"]) } : {}),
      });
    case "live_page_create":
      return runLivePageCreate(cfg.dataDir, args);
    case "live_page_patch": {
      const id = str(args["id"]) ?? "";
      if (!id) throw new Error("id is required.");
      const patch = plainObj(args["patch"]);
      if (!patch) throw new Error("State patch must be a plain object.");
      const page = patchLivePageState(cfg.dataDir, id, patch);
      if (!page) throw new Error(`Live page "${id}" not found.`);
      return { page };
    }
    case "live_page_say": {
      const id = str(args["id"]) ?? "";
      if (!id) throw new Error("id is required.");
      if (typeof args["message"] !== "string") throw new Error("message is required.");
      const page = sayOnLivePage(cfg.dataDir, id, args["message"]);
      if (!page) throw new Error(`Live page "${id}" not found.`);
      return { page };
    }
    case "live_page_actions": {
      const pageId = str(args["pageId"]);
      const rawStatus = str(args["status"]);
      const status = rawStatus === "pending" || rawStatus === "acked" || rawStatus === "failed" ? rawStatus : undefined;
      if (rawStatus && !status) {
        throw new Error(`Invalid status "${rawStatus}": expected "pending", "acked", or "failed".`);
      }
      return {
        actions: listLiveActions(cfg.dataDir, {
          ...(pageId ? { pageId } : {}),
          ...(status ? { status } : {}),
        }),
      };
    }
    case "live_page_ack": {
      const actionId = str(args["actionId"]) ?? "";
      if (!actionId) throw new Error("actionId is required.");
      const failed = bool(args["failed"]);
      const note = typeof args["note"] === "string" ? args["note"] : undefined;
      const action = ackLiveAction(cfg.dataDir, actionId, {
        ...(failed !== undefined ? { failed } : {}),
        ...(note !== undefined ? { note } : {}),
      });
      if (!action) throw new Error(`Live action "${actionId}" not found.`);
      return { action };
    }
    default:
      if (toolId.startsWith("mcp__")) {
        const rest = toolId.slice("mcp__".length);
        const sepIdx = rest.indexOf("__");
        if (sepIdx > 0) {
          const serverId = rest.slice(0, sepIdx);
          const remoteTool = rest.slice(sepIdx + 2);
          return callExternalMcpTool(cfg.dataDir, serverId, remoteTool, args);
        }
      }
      if (toolId.startsWith("reo_")) {
        const { runCompositeTool } = await import("../agents/creations.ts");
        return runCompositeTool(cfg, toolId, args, opts);
      }
      throw new Error(`Unsupported or unknown Wave 1-3 tool: ${toolId}`);
  }
}
