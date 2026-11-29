// Pull request API routes:
//   GET  /api/workitems
//   GET  /api/pulls/:repoId/:number/{diff,file,workitems,signals,detail,overlap,analysis,explain}
//   POST /api/pulls/:repoId/:number/explain
// Read-only toward PR hosts/repos. The server checks cookie, Host, and Origin before these run.

import type { IncomingMessage, ServerResponse } from "node:http";
import type { CompleteFn } from "../brain/client.ts";
import { HttpError, readJson, sendJson } from "../server/http.ts";
import type { GuardConfig } from "../types.ts";
import { GitError } from "../repos/safe-git.ts";
import { runExplainAi, type ExplainBackendInfo } from "./explain.ts";
import { createPrInsight } from "./insight.ts";
import { pullDiff, pullFileDiff } from "./pr-diff.ts";
import { createPullLister } from "./pulls.ts";
import type { PullDeps } from "./pulls.ts";
import { WORK_ITEM_STATES, createWorkItemLister, pullWorkItems } from "./workitems.ts";
import type { WorkItemState } from "./workitems.ts";

export interface PrRouteContext {
  req: IncomingMessage;
  res: ServerResponse;
  path: string;
  method: string;
  cfg: GuardConfig;
  complete?: CompleteFn;
  backendInfo?: () => Promise<ExplainBackendInfo>;
  confirmGate?: (
    body: Record<string, unknown>,
    opts: { action: string; what: string; where: string; sends: unknown },
  ) => boolean;
}

export function createPrRoutes(deps: PullDeps = {}, root = process.cwd()) {
  const listPulls = createPullLister(deps);
  const wiDeps = { ...deps, listPulls };
  const listItems = createWorkItemLister(wiDeps);
  const insight = createPrInsight(deps, root);

  return async function route(c: PrRouteContext): Promise<boolean> {
    const { req, res, path, method, cfg } = c;
    const url = new URL(req.url ?? "/", "http://x");

    if (path === "/api/workitems") {
      if (method !== "GET") return false;
      const state = url.searchParams.get("state") ?? "open";
      if (!(WORK_ITEM_STATES as readonly string[]).includes(state)) {
        throw new HttpError(400, `Use state: ${WORK_ITEM_STATES.join(", ")}.`);
      }
      sendJson(res, 200, await listItems(cfg, url.searchParams.get("repoId") ?? "", state as WorkItemState, url.searchParams.get("refresh") === "1"));
      return true;
    }

    const m = /^\/api\/pulls\/([^/]+)\/(\d{1,9})\/(diff|file|workitems|signals|detail|overlap|analysis|explain)$/.exec(path);
    if (!m) return false;

    const action = m[3]!;
    if (action === "explain") {
      if (method !== "GET" && method !== "POST") return false;
    } else if (method !== "GET") {
      return false;
    }

    let repoId: string;
    try {
      repoId = decodeURIComponent(m[1]!);
    } catch {
      throw new HttpError(404, "No such repo.");
    }
    const number = Number(m[2]);
    const refresh = url.searchParams.get("refresh") === "1";

    try {
      if (action === "diff") {
        sendJson(res, 200, await pullDiff(cfg, repoId, number, url.searchParams.get("ignoreWhitespace") === "1", deps));
      } else if (action === "file") {
        const filePath = url.searchParams.get("path") ?? "";
        if (!filePath.trim()) throw new HttpError(400, "Query parameter `path` is required.");
        sendJson(res, 200, await pullFileDiff(cfg, repoId, number, filePath, url.searchParams.get("ignoreWhitespace") === "1", deps));
      } else if (action === "workitems") {
        sendJson(res, 200, await pullWorkItems(cfg, repoId, number, wiDeps));
      } else if (action === "signals") {
        sendJson(res, 200, await insight.signals(cfg, repoId, number, { refresh }));
      } else if (action === "detail") {
        sendJson(res, 200, await insight.detail(cfg, repoId, number));
      } else if (action === "overlap") {
        sendJson(res, 200, await insight.overlap(cfg, repoId, number));
      } else if (action === "analysis") {
        sendJson(res, 200, await insight.analysis(cfg, repoId, number));
      } else if (action === "explain" && method === "GET") {
        const preview = await insight.explainPreview(cfg, repoId, number);
        const info = c.backendInfo ? await c.backendInfo() : undefined;
        sendJson(res, 200, {
          ...preview,
          model: info?.model || info?.label || null,
          backendLabel: info?.label || null,
        });
      } else if (action === "explain" && method === "POST") {
        const body = await readJson(req);
        const input = await insight.explainInput(cfg, repoId, number);
        const out = await runExplainAi(input, body, {
          dataDir: cfg.dataDir,
          ...(c.complete ? { complete: c.complete } : {}),
          ...(c.backendInfo ? { backendInfo: c.backendInfo } : {}),
          ...(c.confirmGate ? { confirmGate: c.confirmGate } : {}),
        });
        if (!out.pendingConfirm) {
          sendJson(res, 200, out);
        }
      }
    } catch (e) {
      if (e instanceof GitError) throw new HttpError(409, e.message);
      throw e;
    }
    return true;
  };
}
