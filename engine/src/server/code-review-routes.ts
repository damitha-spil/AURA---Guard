// HTTP routes for /api/code-review/*: whole-branch & diff code review, provider auth/keys, and branch tree/blob inspection.
// Mounted behind server.ts's session cookie, Host, and Origin checks.

import type { IncomingMessage, ServerResponse } from "node:http";
import type { CompleteFn } from "../brain/client.ts";
import { validateApiKey } from "../brain/keystore.ts";
import type { Db } from "../index/db.ts";
import { openRepo } from "../repos/repos.ts";
import { GitError } from "../repos/safe-git.ts";
import {
  deleteCodeReviewRun,
  getCodeReviewRun,
  listBranchTree,
  listCodeReviewRuns,
  readBranchBlobView,
  runComprehensiveCodeReview,
  type ComprehensiveReviewRequest,
  type ReviewDepth,
  type ReviewFocus,
  type ReviewMode,
} from "../review/branch-review.ts";
import {
  configureReviewProvider,
  findReviewProviderSpec,
  listReviewProviders,
  removeReviewProviderKey,
  saveReviewProviderKey,
  startOfficialReviewAuth,
  testReviewProvider,
  type ReviewAuthTarget,
  type ReviewGitHost,
  type ReviewProviderDeps,
  type ReviewProviderRegion,
} from "../review/providers-hub.ts";
import type { GuardConfig } from "../types.ts";
import { HttpError, readJson, sendJson } from "./http.ts";

export interface CodeReviewRouteContext {
  req: IncomingMessage;
  res: ServerResponse;
  path: string;
  method: string;
  cfg: GuardConfig;
  complete: CompleteFn;
  openIndex: () => { db: Db; release: () => void } | null;
  confirmGate: (
    res: ServerResponse,
    body: Record<string, unknown>,
    a: { action: string; what: string; where: string; sends: unknown },
  ) => boolean;
  providers?: ReviewProviderDeps;
}

const VALID_AUTH_TARGETS: readonly ReviewAuthTarget[] = ["cli-oauth", "web-signin", "web-signup", "web-keys", "web-docs"];
const VALID_MODES: readonly ReviewMode[] = ["whole-branch", "branch-diff", "focused-folder"];
const VALID_DEPTHS: readonly ReviewDepth[] = ["quick", "standard", "deep"];
const VALID_FOCUS: readonly ReviewFocus[] = ["bugs", "security", "architecture", "performance", "maintainability"];

export async function handleCodeReviewRoute(c: CodeReviewRouteContext): Promise<boolean> {
  const { req, res, path, method, cfg } = c;
  if (!path.startsWith("/api/code-review")) return false;
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const json = (status: number, body: unknown): true => (sendJson(res, status, body), true);

  try {
    if (path === "/api/code-review/providers" && method === "GET") {
      return json(200, { providers: await listReviewProviders(cfg, c.providers) });
    }

    const provMatch = /^\/api\/code-review\/providers\/([a-z0-9-]+)(?:\/(key|signin|test))?$/.exec(path);
    if (provMatch) {
      const id = provMatch[1]!;
      const action = provMatch[2];
      if (!findReviewProviderSpec(id)) throw new HttpError(404, "Unknown review provider.");

      if (!action && method === "PUT") {
        const body = await readJson(req);
        const region = body["region"] === "eu" ? "eu" : body["region"] === "us" ? "us" : undefined;
        const gp = body["gitProvider"] === "gl" || body["gitProvider"] === "bb" || body["gitProvider"] === "gh" ? (body["gitProvider"] as ReviewGitHost) : undefined;
        try {
          const saved = configureReviewProvider(cfg.dataDir, id, {
            ...(typeof body["enabled"] === "boolean" ? { enabled: body["enabled"] } : {}),
            ...(region ? { region: region as ReviewProviderRegion } : {}),
            ...(typeof body["organization"] === "string" ? { organization: body["organization"] } : {}),
            ...(typeof body["projectKey"] === "string" ? { projectKey: body["projectKey"] } : {}),
            ...(typeof body["repository"] === "string" ? { repository: body["repository"] } : {}),
            ...(gp ? { gitProvider: gp } : {}),
            ...(typeof body["binaryPath"] === "string" ? { binaryPath: body["binaryPath"] } : {}),
          });
          return json(200, { ok: true, config: saved, providers: await listReviewProviders(cfg, c.providers) });
        } catch (e) {
          throw new HttpError(400, e instanceof Error ? e.message : "Could not save provider settings.");
        }
      }

      if (action === "key" && method === "PUT") {
        const body = await readJson(req);
        const chk = validateApiKey(body["key"]);
        if (!chk.ok) throw new HttpError(400, chk.error);
        try {
          await saveReviewProviderKey(cfg, id, chk.key, c.providers);
          return json(200, { ok: true, providers: await listReviewProviders(cfg, c.providers) });
        } catch (e) {
          throw new HttpError(400, e instanceof Error ? e.message : "Could not store key.");
        }
      }

      if (action === "key" && method === "DELETE") {
        await removeReviewProviderKey(cfg, id, c.providers);
        return json(200, { ok: true, providers: await listReviewProviders(cfg, c.providers) });
      }

      if (action === "signin" && method === "POST") {
        const body = await readJson(req);
        const mode = body["mode"];
        if (typeof mode !== "string" || !(VALID_AUTH_TARGETS as readonly string[]).includes(mode)) {
          throw new HttpError(400, `Use mode: ${VALID_AUTH_TARGETS.join(", ")}.`);
        }
        try {
          const out = await startOfficialReviewAuth(cfg, id, mode as ReviewAuthTarget, c.providers);
          return json(200, out);
        } catch (e) {
          throw new HttpError(400, e instanceof Error ? e.message : "Could not start official authentication.");
        }
      }

      if (action === "test" && method === "POST") {
        try {
          return json(200, await testReviewProvider(cfg, id, c.providers));
        } catch (e) {
          throw new HttpError(400, e instanceof Error ? e.message : "Provider check failed.");
        }
      }

      throw new HttpError(405, "Method not allowed.");
    }

    if (path === "/api/code-review/runs" && method === "GET") {
      const repoId = url.searchParams.get("repoId") || undefined;
      return json(200, { runs: listCodeReviewRuns(cfg.dataDir, repoId) });
    }

    const runItemMatch = /^\/api\/code-review\/runs\/(cr-[a-z0-9-]+)$/i.exec(path);
    if (runItemMatch) {
      const runId = runItemMatch[1]!;
      if (method === "GET") {
        const run = getCodeReviewRun(cfg.dataDir, runId);
        if (!run) throw new HttpError(404, "Code review run not found.");
        return json(200, { report: run });
      }
      if (method === "DELETE") {
        return json(200, { deleted: deleteCodeReviewRun(cfg.dataDir, runId) });
      }
      throw new HttpError(405, "Method not allowed.");
    }

    const treeMatch = /^\/api\/code-review\/repos\/([^/]+)\/(tree|blob)$/.exec(path);
    if (treeMatch && method === "GET") {
      let repoId: string;
      try {
        repoId = decodeURIComponent(treeMatch[1]!);
      } catch {
        throw new HttpError(404, "No such repo.");
      }
      const kind = treeMatch[2]!;
      const branch = url.searchParams.get("branch") || "HEAD";
      if (kind === "tree") {
        const repo = openRepo(cfg, repoId);
        const tree = await listBranchTree(repo.path, branch);
        return json(200, {
          repoId,
          branch,
          sha: tree.sha,
          folders: tree.folders,
          files: tree.files.map((f) => ({ path: f.path, bytes: f.bytes, secret: f.secret })),
        });
      }
      const filePath = url.searchParams.get("path") || "";
      if (!filePath) throw new HttpError(400, "Query parameter path is required.");
      try {
        return json(200, await readBranchBlobView(cfg, repoId, branch, filePath));
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : "Could not read file from branch.");
      }
    }

    if (path === "/api/code-review/run" && method === "POST") {
      const body = await readJson(req);
      const repoId = typeof body["repoId"] === "string" ? body["repoId"].trim() : "";
      if (!repoId) throw new HttpError(400, "repoId is required.");
      openRepo(cfg, repoId);

      const branch = typeof body["branch"] === "string" && body["branch"].trim() ? body["branch"].trim() : "HEAD";
      const baseBranch = typeof body["baseBranch"] === "string" && body["baseBranch"].trim() ? body["baseBranch"].trim() : undefined;
      const mode = VALID_MODES.includes(body["mode"] as ReviewMode) ? (body["mode"] as ReviewMode) : "whole-branch";
      const depth = VALID_DEPTHS.includes(body["depth"] as ReviewDepth) ? (body["depth"] as ReviewDepth) : "standard";
      const focus = Array.isArray(body["focus"])
        ? body["focus"].filter((x): x is ReviewFocus => typeof x === "string" && (VALID_FOCUS as readonly string[]).includes(x))
        : undefined;
      const scopePath = typeof body["scopePath"] === "string" ? body["scopePath"].trim() : undefined;
      const aiBackend = typeof body["aiBackend"] === "string" ? body["aiBackend"].trim() : undefined;
      const aiModel = typeof body["aiModel"] === "string" ? body["aiModel"].trim() : undefined;
      const engines = Array.isArray(body["engines"])
        ? body["engines"].filter((x): x is string => typeof x === "string" && findReviewProviderSpec(x) !== undefined)
        : ["reo-ai", "reo-tier0-suite"];

      const externalCloud = engines.filter((id) => findReviewProviderSpec(id)?.sendsCodeOffMachine);
      const stream = (req.headers.accept ?? "").includes("application/x-ndjson");

      if (externalCloud.length > 0) {
        const names = externalCloud.map((id) => findReviewProviderSpec(id)?.name ?? id).join(", ");
        // Stream callers using confirmedStream expect 409 JSON or an error event wrapping the confirm JSON.
        const confirmPayload = {
          action: "code-review-external",
          what: `Run external code review engines (${names}) on ${repoId}@${branch}`,
          where: names,
          sends: { repoId, branch, mode, ...(scopePath ? { scopePath } : {}), externalEngines: externalCloud },
        };
        if (stream) {
          // Use a lightweight buffer response check: if confirmToken is invalid/missing, confirmGate sends 409 JSON.
          if (!c.confirmGate(res, body, confirmPayload)) return true;
        } else {
          if (!c.confirmGate(res, body, confirmPayload)) return true;
        }
      }

      const reviewReq: ComprehensiveReviewRequest = {
        repoId,
        branch,
        ...(baseBranch ? { baseBranch } : {}),
        mode,
        depth,
        ...(focus?.length ? { focus } : {}),
        ...(scopePath ? { scopePath } : {}),
        ...(aiBackend ? { aiBackend } : {}),
        ...(aiModel ? { aiModel } : {}),
        engines,
      };

      const ac = new AbortController();
      if (stream) {
        res.on("close", () => {
          if (!res.writableEnded) ac.abort();
        });
      }
      const emit = (ev: unknown): void => {
        if (!res.headersSent) {
          res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8", "X-Accel-Buffering": "no" });
          res.flushHeaders();
        }
        if (!res.writableEnded && !res.destroyed) res.write(JSON.stringify(ev) + "\n");
      };

      const index = c.openIndex();
      try {
        const report = await runComprehensiveCodeReview(cfg, index?.db ?? null, reviewReq, {
          complete: c.complete,
          ...(c.providers ? { providers: c.providers } : {}),
          signal: ac.signal,
          ...(stream ? { onProgress: (ev) => emit(ev) } : {}),
        });
        if (!stream) return json(200, { report });
        if (!res.writableEnded) res.end();
        return true;
      } catch (e) {
        if (!res.headersSent) throw e;
        emit({ type: "error", message: e instanceof HttpError || e instanceof GitError ? e.message : (e instanceof Error ? e.message : "Code review failed.") });
        res.end();
        return true;
      } finally {
        index?.release();
      }
    }

    return false;
  } catch (e) {
    if (e instanceof GitError) throw new HttpError(409, e.message);
    throw e;
  }
}
