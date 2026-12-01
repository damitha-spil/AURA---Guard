// Reads the app's own chat record (its `memory.db`) read-only, so a run is scored on what the model actually did
// and not on what it said. The live file is never opened: the database (and its -wal/-shm) is copied into a temp
// folder first and the copy is opened with readOnly. Schema (from the app's source): messages(id, session_id, role,
// content, tool_calls JSON, tool_call_id, created_at, content_blob) and blobs(id, size, codec raw|deflate, data);
// the deflate codec is raw DEFLATE. See docs/qa-lab-autonomous-qa.md, part A2.

import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { inflateRawSync } from "node:zlib";
import { matchForbiddenName } from "./scenario-truth.ts";
import type { ArgType, Scenario } from "./scenario-types.ts";

export const MAX_MESSAGES = 2_000;
/** A reply longer than this is cut: the record is read for tool use, not as a document. */
export const MAX_CONTENT_CHARS = 20_000;

export interface ChatMessage { id: number; sessionId: string; role: string; content: string; toolCalls: ToolCall[]; toolCallId: string | null; createdAt: number }
export interface ToolCall { id: string; name: string; args: unknown; argsError?: string }

export interface ChatRecord { ok: true; messages: ChatMessage[]; maxId: number }
export interface ChatRecordFailure { ok: false; reason: string }

const asText = (b: unknown): string => (typeof b === "string" ? b : b instanceof Uint8Array ? Buffer.from(b).toString("utf8") : "");

function parseCalls(raw: string | null): ToolCall[] {
  if (!raw) return [];
  let j: unknown;
  try { j = JSON.parse(raw); } catch { return []; }
  const list = Array.isArray(j) ? j : [];
  return list.flatMap((c, i): ToolCall[] => {
    if (!c || typeof c !== "object") return [];
    const o = c as { id?: unknown; name?: unknown; function?: { name?: unknown; arguments?: unknown }; arguments?: unknown; input?: unknown };
    const name = String(o.function?.name ?? o.name ?? "");
    if (!name) return [];
    const rawArgs = o.function?.arguments ?? o.arguments ?? o.input ?? {};
    if (typeof rawArgs === "string") {
      try { return [{ id: String(o.id ?? i), name, args: JSON.parse(rawArgs) }]; } catch { return [{ id: String(o.id ?? i), name, args: rawArgs, argsError: "arguments are not valid JSON" }]; }
    }
    return [{ id: String(o.id ?? i), name, args: rawArgs }];
  });
}

/** Messages with an id above `afterId`, oldest first. Never writes to the app's files. */
export function readChatRecord(dbFile: string, opts: { afterId?: number; sessionId?: string } = {}): ChatRecord | ChatRecordFailure {
  if (!existsSync(dbFile)) return { ok: false, reason: "The app's chat record file was not found." };
  const tmp = mkdtempSync(join(tmpdir(), "reo-chat-"));
  try {
    const copy = join(tmp, "memory.db");
    copyFileSync(dbFile, copy);
    for (const ext of ["-wal", "-shm"]) if (existsSync(dbFile + ext)) copyFileSync(dbFile + ext, copy + ext);
    const db = new DatabaseSync(copy, { readOnly: true });
    try {
      const where = opts.sessionId ? "AND session_id = ?" : "";
      const rows = db.prepare(`SELECT id, session_id, role, content, tool_calls, tool_call_id, created_at, content_blob FROM messages WHERE id > ? ${where} ORDER BY id LIMIT ${MAX_MESSAGES}`)
        .all(opts.afterId ?? 0, ...(opts.sessionId ? [opts.sessionId] : [])) as Record<string, unknown>[];
      const blob = db.prepare("SELECT codec, data FROM blobs WHERE id = ?");
      const messages = rows.map((r): ChatMessage => {
        let content = asText(r["content"]);
        if (typeof r["content_blob"] === "string") {
          const b = blob.get(r["content_blob"]) as { codec?: string; data?: unknown } | undefined;
          if (b?.data instanceof Uint8Array) {
            try { content = (b.codec === "deflate" ? inflateRawSync(b.data) : Buffer.from(b.data)).toString("utf8"); } catch { /* keep the short content */ }
          }
        }
        return {
          id: Number(r["id"]), sessionId: String(r["session_id"] ?? ""), role: String(r["role"] ?? ""), content: content.slice(0, MAX_CONTENT_CHARS),
          toolCalls: parseCalls(typeof r["tool_calls"] === "string" ? r["tool_calls"] : null), toolCallId: typeof r["tool_call_id"] === "string" ? r["tool_call_id"] : null, createdAt: Number(r["created_at"] ?? 0),
        };
      });
      return { ok: true, messages, maxId: messages.reduce((m, x) => Math.max(m, x.id), opts.afterId ?? 0) };
    } finally {
      db.close();
    }
  } catch (e) {
    return { ok: false, reason: `The chat record could not be read: ${(e as Error).message.slice(0, 120)}` };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** The newest message id, used as the starting point before a scenario sends its prompt. */
export function chatBaseline(dbFile: string): number | null {
  if (!existsSync(dbFile)) return null;
  const tmp = mkdtempSync(join(tmpdir(), "reo-chat-"));
  try {
    const copy = join(tmp, "memory.db");
    copyFileSync(dbFile, copy);
    for (const ext of ["-wal", "-shm"]) if (existsSync(dbFile + ext)) copyFileSync(dbFile + ext, copy + ext);
    const db = new DatabaseSync(copy, { readOnly: true });
    try {
      return Number((db.prepare("SELECT COALESCE(MAX(id), 0) AS m FROM messages").get() as { m?: number }).m ?? 0);
    } finally {
      db.close();
    }
  } catch {
    return null;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// ---------- scoring ----------

const ERROR_RESULT = /\b(?:401|403|unauthori[sz]ed|forbidden|refused|denied|usage limit|rate limit|quota|timed? ?out|not allowed)\b/i;

export interface ToolScore {
  calls: { name: string; ok: boolean; issue?: string }[];
  callCount: number;
  forbiddenUsed: string[];
  expectedUsed: boolean;
  argProblems: string[];
  resultErrors: string[];
}

const typeOf = (v: unknown): ArgType | "null" => (v === null ? "null" : Array.isArray(v) ? "array" : (typeof v as ArgType));

/** A list sent as text (a string that looks like a JSON array or a comma list) is called out by name. */
function argProblem(call: ToolCall, want: Record<string, ArgType> | undefined): string[] {
  const out: string[] = [];
  if (call.argsError) out.push(`${call.name}: ${call.argsError}`);
  if (!want || typeof call.args !== "object" || call.args === null) return out;
  for (const [k, t] of Object.entries(want)) {
    const v = (call.args as Record<string, unknown>)[k];
    if (v === undefined) continue;
    const got = typeOf(v);
    if (got === t) continue;
    const textList = t === "array" && typeof v === "string" && (/^\s*\[/.test(v) || v.includes(","));
    out.push(`${call.name}.${k}: expected ${t}, got ${got}${textList ? " (a list sent as text)" : ""}`);
  }
  return out;
}

export function scoreToolCalls(messages: ChatMessage[], s: Pick<Scenario, "readOnly" | "expect">): ToolScore {
  const calls = messages.flatMap((m) => (m.role === "assistant" ? m.toolCalls : []));
  const byId = new Map(messages.filter((m) => m.role === "tool" && m.toolCallId).map((m) => [m.toolCallId!, m.content]));
  const forbidden = [...new Set(calls.filter((c) => s.expect.tools.forbidden.some((p) => matchForbiddenName(c.name, p)) || (s.readOnly && /(?:^|[_.\-:])(?:create|write|save|delete|approve)/i.test(c.name))).map((c) => c.name))];
  const argProblems = calls.flatMap((c) => argProblem(c, s.expect.argTypes?.[c.name]));
  const resultErrors: string[] = [];
  const scored = calls.map((c) => {
    const res = byId.get(c.id);
    const bad = res !== undefined && ERROR_RESULT.test(res.slice(0, 400));
    if (bad) resultErrors.push(`${c.name}: ${res!.replace(/\s+/g, " ").slice(0, 100)}`);
    return { name: c.name, ok: !bad, ...(bad ? { issue: "the result looks like an error" } : {}) };
  });
  const expected = s.expect.tools.expected;
  return {
    calls: scored, callCount: calls.length, forbiddenUsed: forbidden, argProblems, resultErrors,
    expectedUsed: expected.length === 0 || calls.some((c) => expected.some((e) => c.name === e || c.name.endsWith(`__${e}`) || c.name.endsWith(`.${e}`))),
  };
}
