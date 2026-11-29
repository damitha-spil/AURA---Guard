// Outbound and write-capable actions need the owner's explicit confirmation, enforced here in the engine.
// An unknown tool counts as needing it. executeReoTool refuses such an action unless its caller says it was
// confirmed; only the HTTP routes do that, after consuming a one-time token bound to that exact action and
// arguments. MCP callers, scheduled jobs, composite tools and chat tool lines never say so, so they are refused.

import { createHash, randomBytes } from "node:crypto";
import { mcpToolIsReadOnly } from "../plugins/mcp-hub.ts";
import { BUILTIN_TOOLS } from "../tools/registry.ts";

/** A confirmation not used within this time is gone. */
export const CONFIRM_TTL_MS = 5 * 60_000;
/** Bounds the memory of unanswered confirmations; the oldest is dropped. */
export const MAX_PENDING_CONFIRMATIONS = 100;

export const REFUSED_UNCONFIRMED = "This action sends data or changes something outside REO, so the owner must confirm it in the REO window. It cannot be run from here.";

export class ConfirmationRequired extends Error {
  constructor(what: string) {
    super(`${what}: ${REFUSED_UNCONFIRMED}`);
    this.name = "ConfirmationRequired";
  }
}

const s = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** Bundle modes only build a local file: nothing leaves this computer. */
const staysLocal = (toolId: string, args: Record<string, unknown>): boolean =>
  (toolId === "notebooklm_sync" && args["syncRemote"] !== true) ||
  (toolId === "knowledge_provider_sync" && (args["bundleOnly"] === true || !s(args["providerId"]) || s(args["providerId"]) === "repomix-bundle"));

/**
 * True when a tool may not run without the owner's confirmation. A composite (reo_*) is not judged here:
 * each of its steps goes through this again.
 */
export function toolNeedsConfirmation(dataDir: string, toolId: string, args: Record<string, unknown> = {}): boolean {
  if (toolId === "mcp_hub_call_tool") return !mcpToolIsReadOnly(dataDir, s(args["serverId"]), s(args["toolName"]));
  if (toolId.startsWith("mcp__")) {
    const rest = toolId.slice("mcp__".length);
    const at = rest.indexOf("__");
    return at <= 0 || !mcpToolIsReadOnly(dataDir, rest.slice(0, at), rest.slice(at + 2));
  }
  const entry = BUILTIN_TOOLS.find((t) => t.id === toolId);
  if (!entry) return true;
  if (staysLocal(toolId, args)) return false;
  return entry.requiresConfirmation || entry.riskTier === "external_notify";
}

function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v) ?? "null";
}

export class Confirmations {
  private readonly pending = new Map<string, { digest: string; expires: number }>();
  private readonly now: () => number;
  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  private digest(action: string, args: unknown): string {
    return createHash("sha256").update(`${action}\n${stable(args)}`).digest("hex");
  }

  issue(action: string, args: unknown): string {
    const token = randomBytes(18).toString("hex");
    this.pending.set(token, { digest: this.digest(action, args), expires: this.now() + CONFIRM_TTL_MS });
    while (this.pending.size > MAX_PENDING_CONFIRMATIONS) this.pending.delete(this.pending.keys().next().value as string);
    return token;
  }

  /** One use: the token is gone whether or not it matched. */
  consume(token: unknown, action: string, args: unknown): boolean {
    if (typeof token !== "string") return false;
    const p = this.pending.get(token);
    if (!p) return false;
    this.pending.delete(token);
    return p.expires >= this.now() && p.digest === this.digest(action, args);
  }
}
