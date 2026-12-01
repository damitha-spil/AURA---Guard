// HTTP routes of the chat tools: GET /api/tools/catalog (groups, risk, switches), PUT /api/tools/settings (the owner's
// switches), GET /api/chat/capabilities (what REO can do from chat, from the catalogue) and POST /api/chat/command/stop.
// Mounted behind server.ts's cookie, Host and Origin checks.

import type { IncomingMessage, ServerResponse } from "node:http";
import { ACTION_DEFS, buildCatalogue, describeCapabilities } from "../chat/actions/catalogue.ts";
import { stopCommand } from "../chat/actions/command-run.ts";
import { toolCatalogue } from "../chat/actions/tool-host.ts";
import { loadToolSettings, saveToolSettings } from "../chat/actions/tool-settings.ts";
import type { GuardConfig } from "../types.ts";
import { HttpError, readJson, sendJson } from "./http.ts";

export interface ToolsRouteContext { req: IncomingMessage; res: ServerResponse; path: string; method: string; cfg: GuardConfig }

export async function handleToolsRoute(c: ToolsRouteContext): Promise<boolean> {
  const { req, res, path, method, cfg } = c;
  if (path === "/api/tools/catalog" && method === "GET") {
    const settings = loadToolSettings(cfg.dataDir);
    sendJson(res, 200, {
      settings,
      groups: toolCatalogue(settings),
      chatActions: ACTION_DEFS.map((a) => ({ id: a.id, title: a.title, does: a.does, group: a.group, risk: a.risk, confirm: a.confirm })),
    });
    return true;
  }
  if (path === "/api/tools/settings" && (method === "PUT" || method === "POST")) {
    const body = await readJson(req);
    sendJson(res, 200, saveToolSettings(cfg.dataDir, body));
    return true;
  }
  if (path === "/api/chat/capabilities" && method === "GET") {
    const settings = loadToolSettings(cfg.dataDir);
    const cat = buildCatalogue(cfg, settings);
    sendJson(res, 200, { capabilities: cat, text: describeCapabilities(cat, { settings }) });
    return true;
  }
  if (path === "/api/chat/command/stop" && method === "POST") {
    const body = await readJson(req);
    const id = typeof body["id"] === "string" ? body["id"] : "";
    if (!/^[a-f0-9]{16}$/.test(id)) throw new HttpError(400, "Send the id of the process.");
    const r = await stopCommand(id);
    sendJson(res, 200, r);
    return true;
  }
  return false;
}
