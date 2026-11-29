// HTTP routes for /api/live-pages*: interactive `It`-style Live Pages, state patching,
// say banners, action/fault queue, paired displays, and sandboxed HTML document rendering.
// Mounted behind server.ts's session cookie, Host, and Origin checks.

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  ackLiveAction,
  createLivePage,
  deleteLiveDisplay,
  deleteLivePage,
  getLivePage,
  LIVE_PAGE_TEMPLATES,
  listLiveActions,
  listLiveDisplays,
  listLivePages,
  MAX_PAGE_HTML_BYTES,
  pairLiveDisplay,
  patchLivePageState,
  pushPageToDisplays,
  recordLiveAction,
  renderLivePageDocument,
  sayOnLivePage,
  updateLiveDisplay,
  updateLivePage,
  type LiveActionStatus,
  type LivePage,
} from "../live-pages/store.ts";
import { maskOutgoing } from "../mask/mask.ts";
import { maskDeep } from "../qa/safe-out.ts";
import { browserCommand, defaultLaunch } from "../repos/routes.ts";
import type { GuardConfig } from "../types.ts";
import { HttpError, MAX_BODY_BYTES, readJson, sendJson } from "./http.ts";

export interface LivePagesRouteContext {
  req: IncomingMessage;
  res: ServerResponse;
  path: string;
  method: string;
  cfg: GuardConfig;
}

const MAX_ID_CHARS = 80;
/** JSON body cap for page create/update requests carrying up to MAX_PAGE_HTML_BYTES of HTML plus metadata. */
const MAX_PAGE_JSON_BYTES = MAX_PAGE_HTML_BYTES + 64 * 1024;
const VALID_ACTION_STATUSES: readonly LiveActionStatus[] = ["pending", "acked", "failed"];

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function optText(v: unknown, max = 4000): string | undefined {
  if (typeof v !== "string") return undefined;
  const clean = maskOutgoing(v.trim()).text;
  return clean ? clean.slice(0, max) : undefined;
}

function decodeId(raw: string, field: string): string {
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    throw new HttpError(400, `Invalid ${field}.`);
  }
  const clean = decoded.trim();
  if (!clean || clean.length > MAX_ID_CHARS || /[\u0000-\u001f]/.test(clean)) {
    throw new HttpError(400, `Invalid ${field}.`);
  }
  return clean;
}

async function readOptionalJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const hasContentType = Boolean(req.headers["content-type"]);
  const contentLength = Number(req.headers["content-length"] ?? 0);
  if (!hasContentType && (!Number.isFinite(contentLength) || contentLength === 0)) {
    return {};
  }
  return readJson(req);
}

/**
 * Reads JSON bodies for Live Page create/update endpoints, allowing payloads up to `MAX_PAGE_JSON_BYTES`
 * so full `MAX_PAGE_HTML_BYTES` (256 KiB) HTML surfaces can be saved while delegating normal bodies to `readJson`.
 */
async function readPageJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const len = Number(req.headers["content-length"] ?? 0);
  if (Number.isFinite(len) && len > 0 && len <= MAX_BODY_BYTES) {
    return readJson(req);
  }
  const type = (req.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase();
  if (type !== "application/json") throw new HttpError(415, "Send JSON.");
  if (Number.isFinite(len) && len > MAX_PAGE_JSON_BYTES) {
    throw new HttpError(413, "That request is too large.");
  }

  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_PAGE_JSON_BYTES) {
      throw new HttpError(413, "That request is too large.");
    }
    chunks.push(c as Buffer);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    throw new HttpError(400, "That was not valid JSON.");
  }
  if (!isPlainObject(parsed)) {
    throw new HttpError(400, "That was not valid JSON.");
  }
  return parsed;
}

function mapStoreError(err: unknown, fallback: string): HttpError {
  if (err instanceof HttpError) return err;
  const msg = err instanceof Error ? err.message : fallback;
  const lower = msg.toLowerCase();
  if (lower.includes("not found")) return new HttpError(404, msg);
  if (lower.includes("already exists")) return new HttpError(409, msg);
  if (lower.includes("exceeds limit")) return new HttpError(413, msg);
  if (lower.includes("too many")) return new HttpError(409, msg);
  return new HttpError(400, msg);
}

function parseActionStatus(raw: string | null): LiveActionStatus | undefined {
  if (!raw) return undefined;
  if (!(VALID_ACTION_STATUSES as readonly string[]).includes(raw)) {
    throw new HttpError(400, `status must be one of: ${VALID_ACTION_STATUSES.join(", ")}.`);
  }
  return raw as LiveActionStatus;
}

function withRenderedHtml(dataDir: string, page: LivePage) {
  return {
    ...page,
    renderedHtml: renderLivePageDocument(dataDir, page.id, { mode: "iframe" }),
  };
}

/** Handles all `/api/live-pages*` HTTP routes. Returns `false` when the path does not belong to Live Pages. */
export async function handleLivePagesRoute(c: LivePagesRouteContext): Promise<boolean> {
  const { req, res, path, method, cfg } = c;
  if (path !== "/api/live-pages" && !path.startsWith("/api/live-pages/")) return false;

  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const json = (status: number, body: unknown): true => (sendJson(res, status, maskDeep(body)), true);

  if (path === "/api/live-pages/summary") {
    if (method !== "GET") throw new HttpError(405, "Method not allowed.");
    const rawPages = listLivePages(cfg.dataDir);
    const renderedHtmlById: Record<string, string> = {};
    const pages = rawPages.map((p) => {
      const renderedHtml = renderLivePageDocument(cfg.dataDir, p.id, { mode: "iframe" });
      renderedHtmlById[p.id] = renderedHtml;
      return { ...p, renderedHtml };
    });
    return json(200, {
      pages,
      renderedHtmlById,
      actions: listLiveActions(cfg.dataDir),
      displays: listLiveDisplays(cfg.dataDir),
      templates: LIVE_PAGE_TEMPLATES,
    });
  }

  if (path === "/api/live-pages") {
    if (method === "GET") {
      const chatId = optText(url.searchParams.get("chatId"), MAX_ID_CHARS);
      const pages = listLivePages(cfg.dataDir)
        .filter((p) => !chatId || p.chatId === chatId)
        .map((p) => withRenderedHtml(cfg.dataDir, p));
      return json(200, { pages });
    }

    if (method === "POST") {
      const body = await readPageJson(req);
      if (body["state"] !== undefined && !isPlainObject(body["state"])) {
        throw new HttpError(400, "state must be a JSON object.");
      }
      if (body["html"] !== undefined && typeof body["html"] !== "string") {
        throw new HttpError(400, "html must be a string.");
      }
      const rawTemplateId =
        typeof body["templateId"] === "string"
          ? body["templateId"]
          : (typeof body["template"] === "string" ? body["template"] : undefined);
      try {
        const page = createLivePage(cfg.dataDir, {
          ...(typeof body["id"] === "string" ? { id: body["id"] } : {}),
          ...(typeof body["title"] === "string" ? { title: body["title"] } : {}),
          ...(rawTemplateId ? { templateId: rawTemplateId } : {}),
          ...(typeof body["html"] === "string" ? { html: body["html"] } : {}),
          ...(isPlainObject(body["state"]) ? { state: body["state"] } : {}),
          ...(typeof body["chatId"] === "string" ? { chatId: body["chatId"] } : {}),
          ...(typeof body["say"] === "string" ? { say: body["say"] } : {}),
        });
        return json(201, { ok: true, page: withRenderedHtml(cfg.dataDir, page) });
      } catch (e) {
        throw mapStoreError(e, "Could not create live page.");
      }
    }

    throw new HttpError(405, "Method not allowed.");
  }

  if (path === "/api/live-pages/displays") {
    if (method !== "GET") throw new HttpError(405, "Method not allowed.");
    return json(200, { displays: listLiveDisplays(cfg.dataDir) });
  }

  if (path === "/api/live-pages/displays/pair") {
    if (method !== "POST") throw new HttpError(405, "Method not allowed.");
    const body = await readOptionalJson(req);
    if (body["agentsAllowed"] !== undefined && typeof body["agentsAllowed"] !== "boolean") {
      throw new HttpError(400, "agentsAllowed must be a boolean.");
    }
    const name = optText(body["name"] ?? body["label"], 160);
    const activePageId =
      body["activePageId"] === null
        ? null
        : (typeof body["activePageId"] === "string" ? optText(body["activePageId"], MAX_ID_CHARS) : undefined);
    try {
      const display = pairLiveDisplay(cfg.dataDir, {
        ...(name ? { name } : {}),
        ...(typeof body["agentsAllowed"] === "boolean" ? { agentsAllowed: body["agentsAllowed"] } : {}),
        ...(activePageId !== undefined ? { activePageId } : {}),
      });
      return json(201, { ok: true, display });
    } catch (e) {
      throw mapStoreError(e, "Could not pair live display.");
    }
  }

  const displayMatch = /^\/api\/live-pages\/displays\/([^/]+)$/.exec(path);
  if (displayMatch) {
    const id = decodeId(displayMatch[1]!, "display id");
    if (method === "PATCH") {
      const body = await readJson(req);
      if (body["agentsAllowed"] !== undefined && typeof body["agentsAllowed"] !== "boolean") {
        throw new HttpError(400, "agentsAllowed must be a boolean.");
      }
      if (
        body["lockedPageId"] !== undefined &&
        body["lockedPageId"] !== null &&
        typeof body["lockedPageId"] !== "string"
      ) {
        throw new HttpError(400, "lockedPageId must be a string or null.");
      }
      if (
        body["activePageId"] !== undefined &&
        body["activePageId"] !== null &&
        typeof body["activePageId"] !== "string"
      ) {
        throw new HttpError(400, "activePageId must be a string or null.");
      }
      try {
        const display = updateLiveDisplay(cfg.dataDir, id, {
          ...(typeof body["name"] === "string" ? { name: body["name"] } : {}),
          ...(typeof body["agentsAllowed"] === "boolean" ? { agentsAllowed: body["agentsAllowed"] } : {}),
          ...(body["lockedPageId"] !== undefined
            ? { lockedPageId: body["lockedPageId"] as string | null }
            : {}),
          ...(body["activePageId"] !== undefined
            ? { activePageId: body["activePageId"] as string | null }
            : {}),
        });
        if (!display) throw new HttpError(404, "Live display not found.");
        return json(200, { ok: true, display });
      } catch (e) {
        throw mapStoreError(e, "Could not update live display.");
      }
    }

    if (method === "DELETE") {
      const deleted = deleteLiveDisplay(cfg.dataDir, id);
      if (!deleted) throw new HttpError(404, "Live display not found.");
      return json(200, { ok: true, deleted: true, id });
    }

    throw new HttpError(405, "Method not allowed.");
  }

  if (path === "/api/live-pages/actions") {
    if (method !== "GET") throw new HttpError(405, "Method not allowed.");
    const pageId = optText(url.searchParams.get("pageId"), MAX_ID_CHARS);
    const status = parseActionStatus(url.searchParams.get("status"));
    return json(200, {
      actions: listLiveActions(cfg.dataDir, {
        ...(pageId ? { pageId } : {}),
        ...(status ? { status } : {}),
      }),
    });
  }

  const ackMatch = /^\/api\/live-pages\/actions\/([^/]+)\/ack$/.exec(path);
  if (ackMatch) {
    if (method !== "POST") throw new HttpError(405, "Method not allowed.");
    const actionId = decodeId(ackMatch[1]!, "action id");
    const body = await readOptionalJson(req);
    if (body["failed"] !== undefined && typeof body["failed"] !== "boolean") {
      throw new HttpError(400, "failed must be a boolean.");
    }
    const failed = typeof body["failed"] === "boolean" ? body["failed"] : body["status"] === "failed";
    const note = typeof body["note"] === "string" ? body["note"] : undefined;
    const action = ackLiveAction(cfg.dataDir, actionId, {
      failed,
      ...(note !== undefined ? { note } : {}),
    });
    if (!action) throw new HttpError(404, "Live action not found.");
    return json(200, { ok: true, action });
  }

  const pageMatch = /^\/api\/live-pages\/([^/]+)(?:\/(render|pulse|state|say|push|action))?$/.exec(path);
  if (!pageMatch) return false;

  const pageId = decodeId(pageMatch[1]!, "page id");
  const subRoute = pageMatch[2];

  if (!subRoute) {
    if (method === "GET") {
      const page = getLivePage(cfg.dataDir, pageId);
      if (!page) throw new HttpError(404, "Live page not found.");
      return json(200, { page: withRenderedHtml(cfg.dataDir, page) });
    }

    if (method === "PUT") {
      const body = await readPageJson(req);
      if (body["state"] !== undefined && !isPlainObject(body["state"])) {
        throw new HttpError(400, "state must be a JSON object.");
      }
      if (body["html"] !== undefined && typeof body["html"] !== "string") {
        throw new HttpError(400, "html must be a string.");
      }
      try {
        const page = updateLivePage(cfg.dataDir, pageId, {
          ...(typeof body["title"] === "string" ? { title: body["title"] } : {}),
          ...(typeof body["html"] === "string" ? { html: body["html"] } : {}),
          ...(typeof body["templateId"] === "string" ? { templateId: body["templateId"] } : {}),
          ...(isPlainObject(body["state"]) ? { state: body["state"] } : {}),
          ...(typeof body["say"] === "string" ? { say: body["say"] } : {}),
          ...(body["fault"] === null || typeof body["fault"] === "string"
            ? { fault: body["fault"] as string | null }
            : {}),
          ...(body["chatId"] === null || typeof body["chatId"] === "string"
            ? { chatId: body["chatId"] as string | null }
            : {}),
        });
        if (!page) throw new HttpError(404, "Live page not found.");
        return json(200, { ok: true, page: withRenderedHtml(cfg.dataDir, page) });
      } catch (e) {
        throw mapStoreError(e, "Could not update live page.");
      }
    }

    if (method === "DELETE") {
      const deleted = deleteLivePage(cfg.dataDir, pageId);
      if (!deleted) throw new HttpError(404, "Live page not found.");
      return json(200, { ok: true, deleted: true, id: pageId });
    }

    throw new HttpError(405, "Method not allowed.");
  }

  if (subRoute === "render") {
    if (method !== "GET") throw new HttpError(405, "Method not allowed.");
    const rawMode = url.searchParams.get("mode");
    if (rawMode && rawMode !== "iframe" && rawMode !== "standalone") {
      throw new HttpError(400, "mode must be iframe or standalone.");
    }
    const mode = rawMode === "standalone" ? "standalone" : "iframe";
    const displayId = optText(url.searchParams.get("displayId"), MAX_ID_CHARS);
    const page = getLivePage(cfg.dataDir, pageId);
    if (!page) throw new HttpError(404, "Live page not found.");
    const html = renderLivePageDocument(cfg.dataDir, pageId, {
      mode,
      ...(displayId ? { displayId } : {}),
    });
    return json(200, { html, page });
  }

  if (subRoute === "pulse") {
    if (method !== "GET") throw new HttpError(405, "Method not allowed.");
    const page = getLivePage(cfg.dataDir, pageId);
    if (!page) throw new HttpError(404, "Live page not found.");
    return json(200, {
      revision: page.revision,
      state: page.state,
      say: page.say,
      fault: page.fault ?? null,
    });
  }

  if (subRoute === "state") {
    if (method !== "PATCH") throw new HttpError(405, "Method not allowed.");
    const body = await readJson(req);
    let patchObj: Record<string, unknown>;
    let replace = false;
    if (body["patch"] !== undefined) {
      if (!isPlainObject(body["patch"])) throw new HttpError(400, "patch must be a JSON object.");
      patchObj = body["patch"];
      replace = body["replace"] === true;
    } else if (body["state"] !== undefined) {
      if (!isPlainObject(body["state"])) throw new HttpError(400, "state must be a JSON object.");
      patchObj = body["state"];
      replace = body["replace"] === true;
    } else {
      patchObj = body;
    }

    try {
      const page = patchLivePageState(cfg.dataDir, pageId, patchObj, replace);
      if (!page) throw new HttpError(404, "Live page not found.");
      return json(200, { ok: true, page, revision: page.revision, state: page.state });
    } catch (e) {
      throw mapStoreError(e, "Could not patch live page state.");
    }
  }

  if (subRoute === "say") {
    if (method !== "POST") throw new HttpError(405, "Method not allowed.");
    const body = await readJson(req);
    const rawMessage = body["message"] ?? body["say"] ?? body["text"];
    if (typeof rawMessage !== "string") {
      throw new HttpError(400, "message must be a string.");
    }
    const page = sayOnLivePage(cfg.dataDir, pageId, rawMessage);
    if (!page) throw new HttpError(404, "Live page not found.");
    return json(200, { ok: true, page, say: page.say });
  }

  if (subRoute === "push") {
    if (method !== "POST") throw new HttpError(405, "Method not allowed.");
    const body = await readOptionalJson(req);
    const displayId = optText(body["displayId"], MAX_ID_CHARS);
    const everywhere = typeof body["everywhere"] === "boolean" ? body["everywhere"] : undefined;
    try {
      const result = pushPageToDisplays(cfg.dataDir, pageId, {
        ...(displayId ? { displayId } : {}),
        ...(everywhere !== undefined ? { everywhere } : {}),
      });
      if (displayId && result.pushed.length === 0 && result.skipped.length > 0) {
        const skip = result.skipped[0]!;
        const reasonText =
          skip.reason === "agents_off"
            ? `Display "${skip.name}" has agent pushes disabled (agents_off).`
            : `Display "${skip.name}" is locked to another page (locked).`;
        return json(409, { ok: false, error: reasonText, ...result });
      }
      return json(200, { ok: true, ...result });
    } catch (e) {
      throw mapStoreError(e, "Could not push live page to displays.");
    }
  }

  if (subRoute === "open") {
    if (method !== "POST") throw new HttpError(405, "Method not allowed.");
    const page = getLivePage(cfg.dataDir, pageId);
    if (!page) throw new HttpError(404, "Live page not found.");
    const body = await readOptionalJson(req);
    const displayId = optText(body["displayId"], MAX_ID_CHARS);
    const host = req.headers.host || "127.0.0.1:4318";
    const qs = displayId ? `?display=${encodeURIComponent(displayId)}` : "";
    const url = `http://${host}/live/${encodeURIComponent(page.id)}${qs}`;
    const cmd = browserCommand(url);
    await defaultLaunch(cmd.command, cmd.args);
    return json(200, { ok: true, url });
  }

  if (subRoute === "action") {
    if (method !== "POST") throw new HttpError(405, "Method not allowed.");
    const body = await readJson(req);
    const action = optText(body["action"], 120);
    const fault = typeof body["fault"] === "string" ? body["fault"].trim() : undefined;
    if (!action && !fault) {
      throw new HttpError(400, "action is required.");
    }
    if (body["data"] !== undefined && !isPlainObject(body["data"])) {
      throw new HttpError(400, "data must be a JSON object.");
    }
    const displayId = optText(body["displayId"], MAX_ID_CHARS);
    const stateRevision =
      typeof body["stateRevision"] === "number" && Number.isFinite(body["stateRevision"])
        ? Math.trunc(body["stateRevision"])
        : undefined;
    try {
      const result = recordLiveAction(cfg.dataDir, pageId, {
        action: action ?? "it:fault",
        ...(isPlainObject(body["data"]) ? { data: body["data"] } : {}),
        ...(displayId ? { displayId } : {}),
        ...(fault ? { fault } : {}),
        ...(stateRevision !== undefined ? { stateRevision } : {}),
      });
      return json(201, { ok: true, ...result });
    } catch (e) {
      throw mapStoreError(e, "Could not record live action.");
    }
  }

  return false;
}
