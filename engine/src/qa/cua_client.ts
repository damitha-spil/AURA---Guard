// Cua Driver MCP client for AURA Guard.
// Connects to `cua-driver mcp` via stdio (using @modelcontextprotocol/sdk) or an injected
// transport for tests. Never invokes shell strings, and hard-blocks focus-stealing / destructive tools.
// Shapes below were checked against cua-driver 0.68.0 (describe + real calls); fixtures are in
// engine/test/fixtures/cua/.

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { envValue } from "../config.ts";
import type { GuardConfig } from "../types.ts";

/** Safety limit: max wait for a single cua-driver MCP tool call. */
export const CUA_CALL_TIMEOUT_MS = 15_000;
/** Safety limit: max wait when probing if cua-driver is installed. */
export const CUA_PROBE_TIMEOUT_MS = 3_000;

/**
 * The only tools REO calls. A new or renamed driver tool is refused until it is added here.
 * Dialogs, file pickers, resize and title-bar checks need no new tool: they use these seven.
 * Left out on purpose: set_value (fails on file-picker fields), hotkey (modifiers swap the
 * foreground window), invoke_menu and run_steps (nothing we need), and every browser_* tool.
 */
export const ALLOWED_CUA_TOOLS = new Set([
  "list_windows", "get_window_state", "click", "type_text", "press_key", "scroll", "set_window_frame",
]);

/** Tools that are never exposed or invoked by AURA Guard (focus theft, full-screen privacy, process kill). */
export const BLOCKED_CUA_TOOLS = new Set([
  "kill_app",
  "bring_to_front",
  "get_desktop_state",
  "launch_app",
]);

export interface CuaBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CuaWindowInfo {
  pid: number;
  /** The driver's window id (an HWND). Kept as text here; the driver wants an integer, so calls convert it. */
  windowId: string;
  title: string;
  /** Lower-case program name from the driver's app_name. */
  processName: string;
  /** Runs as administrator. 0.68.0 does not report this, so it is normally absent. */
  elevated?: boolean | "unknown";
  bounds?: CuaBounds;
  minimized?: boolean;
  onScreen?: boolean;
}

export interface CuaTreeNode {
  token: string;
  role: string;
  /** The driver's label for the row. */
  name: string;
  /** Same as name (kept for older callers). */
  text: string;
  value: string;
  enabled?: boolean;
  password?: boolean;
  bounds?: CuaBounds;
  children?: CuaTreeNode[];
}

export interface CuaWindowState {
  pid: number;
  windowId: string;
  tree: CuaTreeNode[];
  /** Display-only rows (static text, dialog message text); they cannot be clicked. */
  observations: { role: string; label: string }[];
  title: string;
  bounds?: CuaBounds;
  truncated: boolean;
  snapshotId: string;
  screenshotBase64: string | null;
  mimeType: string | null;
}

export interface CuaToolResult {
  content?: { type?: string; text?: string; data?: string; mimeType?: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export interface CuaTransport {
  callTool(name: string, args: Record<string, unknown>): Promise<CuaToolResult>;
  close(): Promise<void>;
}

export class CuaToolBlockedError extends Error {
  constructor(tool: string) {
    super(`Blocked cua-driver tool "${tool}": AURA Guard forbids focus-stealing, full-desktop capture, and process termination.`);
    this.name = "CuaToolBlockedError";
  }
}

export class CuaBackgroundUnavailableError extends Error {
  constructor(detail: string) {
    super(`background_unavailable: ${detail}`);
    this.name = "CuaBackgroundUnavailableError";
  }
}

export class CuaDriverError extends Error {
  readonly code: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = "CuaDriverError";
    this.code = code;
  }
}

export function resolveCuaCommand(cfg: GuardConfig): string {
  const fromEnv = envValue("CUA_DRIVER_CMD");
  if (fromEnv) return fromEnv;
  if (cfg.cuaDriver?.command?.trim()) return cfg.cuaDriver.command.trim();
  const local = envValue("LOCALAPPDATA");
  const installed = local ? join(local, "Programs", "Cua", "cua-driver", "bin", "cua-driver.exe") : "";
  return installed && existsSync(installed) ? installed : "cua-driver";
}

/** Checks whether the cua-driver binary is installed and callable (read-only `--version`). */
export function probeCuaDriver(cfg: GuardConfig): Promise<{ available: boolean; command: string; version: string | null; error?: string }> {
  const command = resolveCuaCommand(cfg);
  return new Promise((res) => {
    execFile(command, ["--version"], { windowsHide: true, timeout: CUA_PROBE_TIMEOUT_MS }, (err, stdout) => {
      if (err) {
        res({ available: false, command, version: null, error: err.message.split("\n")[0] ?? "not installed" });
      } else {
        res({ available: true, command, version: stdout.trim() || "installed" });
      }
    });
  });
}

export async function createMcpCuaTransport(cfg: GuardConfig): Promise<CuaTransport> {
  const command = resolveCuaCommand(cfg);
  const timeoutMs = Math.min(CUA_CALL_TIMEOUT_MS, cfg.cuaDriver?.timeoutMs ?? CUA_CALL_TIMEOUT_MS);
  const transport = new StdioClientTransport({ command, args: ["mcp"] });
  const client = new Client({ name: "aura-guard-qa", version: "0.1.0" }, { capabilities: {} });
  await client.connect(transport);
  return {
    async callTool(name, args) {
      return await client.callTool({ name, arguments: args }, undefined, { timeout: timeoutMs }) as CuaToolResult;
    },
    async close() {
      await client.close();
    },
  };
}

/** Reads a tool result. Real results carry the data in structuredContent; the text part is a sentence. */
function readResult(res: CuaToolResult): Record<string, unknown> {
  const text = (res.content ?? []).filter((c) => c.type === "text" && typeof c.text === "string").map((c) => c.text as string).join("\n").trim();
  const sc = (res.structuredContent ?? {}) as Record<string, unknown>;
  if (res.isError || sc["effect"] === "refused") {
    const code = typeof sc["code"] === "string" ? sc["code"] : "";
    const refusal = sc["refusal"] as { code?: string; message?: string } | undefined;
    const detail = `${code || refusal?.code || ""} ${refusal?.message ?? text}`.trim();
    if (/background_unavailable/.test(`${code} ${text} ${refusal?.code ?? ""}`)) throw new CuaBackgroundUnavailableError(detail);
    throw new CuaDriverError(detail || "cua-driver tool failed", code || refusal?.code || "");
  }
  if (Object.keys(sc).length) return sc;
  try { return JSON.parse(text) as Record<string, unknown>; } catch { return text ? { text } : {}; }
}

/** Safety bounds for background window resize frames. */
export const MIN_FRAME_WIDTH = 320;
export const MAX_FRAME_WIDTH = 3840;
export const MIN_FRAME_HEIGHT = 240;
export const MAX_FRAME_HEIGHT = 2160;
/** Tree read limits: the driver default (250 rows, 1 s) cuts file pickers short. */
export const TREE_MAX_ELEMENTS = 2000;
export const TREE_TIMEOUT_MS = 8000;

function normalizeBounds(raw: unknown): CuaBounds | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const o = raw as Record<string, unknown>;
  const x = Number(o["x"]);
  const y = Number(o["y"]);
  const width = Number(o["width"] ?? o["w"]);
  const height = Number(o["height"] ?? o["h"]);
  if (![x, y, width, height].every(Number.isFinite)) return undefined;
  return { x, y, width, height };
}

/** Real rows are flat with parent_index; this builds the nested tree. */
export function normalizeElements(raw: unknown): CuaTreeNode[] {
  if (!Array.isArray(raw)) return [];
  const rows = raw.map((n) => {
    const o = (n && typeof n === "object" ? n : {}) as Record<string, unknown>;
    const bounds = normalizeBounds(o["frame"]);
    const label = String(o["label"] ?? "");
    const node: CuaTreeNode = {
      token: String(o["element_token"] ?? ""),
      role: String(o["role"] ?? ""),
      name: label,
      text: label,
      value: o["value"] === undefined || o["value"] === null ? "" : String(o["value"]),
      ...(typeof o["enabled"] === "boolean" ? { enabled: o["enabled"] } : {}),
      ...(o["is_password"] === true ? { password: true } : {}),
      ...(bounds ? { bounds } : {}),
    };
    return { node, parent: typeof o["parent_index"] === "number" ? o["parent_index"] : null, index: typeof o["element_index"] === "number" ? o["element_index"] : -1 };
  });
  const byIndex = new Map(rows.map((r) => [r.index, r.node]));
  const roots: CuaTreeNode[] = [];
  for (const r of rows) {
    const parent = r.parent === null ? undefined : byIndex.get(r.parent);
    if (parent) (parent.children ??= []).push(r.node);
    else roots.push(r.node);
  }
  return roots;
}

/** One list_windows row. */
export function normalizeWindow(w: unknown): CuaWindowInfo {
  const o = (w && typeof w === "object" ? w : {}) as Record<string, unknown>;
  const bounds = normalizeBounds(o["bounds"]);
  return {
    pid: Number(o["pid"] ?? 0),
    windowId: String(o["window_id"] ?? ""),
    title: String(o["title"] ?? ""),
    processName: String(o["app_name"] ?? "").toLowerCase(),
    ...(bounds ? { bounds } : {}),
    ...(typeof o["minimized"] === "boolean" ? { minimized: o["minimized"] } : {}),
    ...(typeof o["is_on_screen"] === "boolean" ? { onScreen: o["is_on_screen"] } : {}),
  };
}

/** Key names the driver accepts (lower case, "return" not "enter"), from the names journeys use. */
export function toDriverKey(key: string): { key: string; modifiers: string[] } {
  const parts = key.split("+").map((p) => p.trim().toLowerCase()).filter(Boolean);
  const last = parts.pop() ?? "";
  const alias: Record<string, string> = { enter: "return", esc: "escape", del: "delete", pgup: "pageup", pgdn: "pagedown", arrowup: "up", arrowdown: "down", arrowleft: "left", arrowright: "right" };
  const mods = parts.map((m) => (m === "control" ? "ctrl" : m === "option" ? "alt" : m));
  return { key: alias[last] ?? last, modifiers: mods };
}

const intId = (id: string): number => {
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`Invalid window id "${id}"; the driver needs an integer.`);
  return n;
};

export class CuaClient {
  private readonly transport: CuaTransport;
  /** Snapshot id -> pid, because type_text wants the pid beside a token. */
  private readonly snapshotPid = new Map<string, number>();

  constructor(transport: CuaTransport) {
    this.transport = transport;
  }

  private async invoke(tool: string, args: Record<string, unknown>): Promise<CuaToolResult> {
    if (BLOCKED_CUA_TOOLS.has(tool) || !ALLOWED_CUA_TOOLS.has(tool)) throw new CuaToolBlockedError(tool);
    // No foreground fallback, ever.
    if (args["delivery_mode"] !== undefined && args["delivery_mode"] !== "background") throw new CuaToolBlockedError(`${tool} (foreground delivery)`);
    return await this.transport.callTool(tool, args);
  }

  /** Windows, optionally only those of one pid. An owned dialog has its own row (same pid, new id). */
  async listWindows(pid?: number): Promise<CuaWindowInfo[]> {
    const sc = readResult(await this.invoke("list_windows", pid ? { pid } : {}));
    const list = Array.isArray(sc["windows"]) ? (sc["windows"] as unknown[]) : [];
    return list.map(normalizeWindow);
  }

  async getWindowState(pid: number, windowId: string, includeScreenshot = true): Promise<CuaWindowState> {
    const res = await this.invoke("get_window_state", {
      pid,
      window_id: intId(windowId),
      tree_format: "elements",
      include_screenshot: includeScreenshot,
      max_elements: TREE_MAX_ELEMENTS,
      timeout_ms: TREE_TIMEOUT_MS,
    });
    const sc = readResult(res);
    if (sc["elements"] === undefined) throw new Error("cua-driver did not return the element list (tree_format elements).");
    const img = (res.content ?? []).find((c) => c.type === "image" && typeof c.data === "string");
    const snapshotId = String(sc["snapshot_id"] ?? "");
    if (snapshotId) this.snapshotPid.set(snapshotId, pid);
    const obs = Array.isArray(sc["observations"]) ? (sc["observations"] as Record<string, unknown>[]) : [];
    const bounds = normalizeBounds(sc["window_bounds"]);
    return {
      pid,
      windowId,
      tree: normalizeElements(sc["elements"]),
      observations: obs.map((o) => ({ role: String(o["role"] ?? ""), label: String(o["label"] ?? "") })),
      title: String(sc["window_title"] ?? ""),
      ...(bounds ? { bounds } : {}),
      truncated: sc["truncated"] === true || sc["elements_complete"] === false,
      snapshotId,
      screenshotBase64: img?.data ?? null,
      mimeType: img?.mimeType ?? (img ? "image/png" : null),
    };
  }

  /** Sent is not proven: the driver usually answers effect "unverifiable". Read the window afterwards. */
  async clickToken(elementToken: string): Promise<{ effect: string }> {
    const sc = readResult(await this.invoke("click", { element_token: elementToken, delivery_mode: "background" }));
    return { effect: String(sc["effect"] ?? "unknown") };
  }

  async typeText(elementToken: string, text: string): Promise<void> {
    const pid = this.snapshotPid.get(elementToken.split(":")[0] ?? "");
    readResult(await this.invoke("type_text", { element_token: elementToken, text, ...(pid ? { pid } : {}), delivery_mode: "background" }));
  }

  /**
   * press_key can return an error when the key closed the window (the key-up hits a destroyed
   * window), so callers confirm by reading the window list.
   */
  async pressKey(pid: number, windowId: string, key: string): Promise<void> {
    const k = toDriverKey(key);
    readResult(await this.invoke("press_key", {
      pid, window_id: intId(windowId), key: k.key, ...(k.modifiers.length ? { modifiers: k.modifiers } : {}), delivery_mode: "background",
    }));
  }

  async scroll(pid: number, windowId: string, direction: "up" | "down" | "left" | "right", amount = 3): Promise<void> {
    readResult(await this.invoke("scroll", { pid, window_id: intId(windowId), direction, amount, by: "line", delivery_mode: "background" }));
  }

  /** Sets the size and keeps the top-left corner. The driver refuses a minimized window. */
  async setWindowFrame(pid: number, windowId: string, width: number, height: number, at?: { x: number; y: number }): Promise<void> {
    if (!Number.isFinite(width) || width < MIN_FRAME_WIDTH || width > MAX_FRAME_WIDTH) {
      throw new Error(`Invalid window frame width ${width}; must be between ${MIN_FRAME_WIDTH} and ${MAX_FRAME_WIDTH}.`);
    }
    if (!Number.isFinite(height) || height < MIN_FRAME_HEIGHT || height > MAX_FRAME_HEIGHT) {
      throw new Error(`Invalid window frame height ${height}; must be between ${MIN_FRAME_HEIGHT} and ${MAX_FRAME_HEIGHT}.`);
    }
    let pos = at;
    if (!pos) {
      const w = (await this.listWindows(pid)).find((x) => x.windowId === windowId);
      if (!w?.bounds) throw new Error("The window's current position could not be read.");
      pos = { x: w.bounds.x, y: w.bounds.y };
    }
    // set_window_frame has no delivery_mode (a system call, not input), so none is sent.
    readResult(await this.invoke("set_window_frame", { pid, window_id: intId(windowId), x: pos.x, y: pos.y, width: Math.round(width), height: Math.round(height) }));
  }

  async close(): Promise<void> {
    await this.transport.close();
  }
}
