// The owner's switches for chat tools. Everything that reaches outside this computer or runs a command is OFF
// until the owner turns it on in the Tools page. Stored in <dataDir>/tool-settings.json (git-ignored).

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export interface ToolSettings {
  /** Web tools (web_search, web_fetch, browser_render) may be used from chat. */
  network: boolean;
  /** Chat may write and run commands (still only after the person confirms each one). */
  shell: boolean;
  /** With `shell` on: read-only commands from the built-in list run without asking. */
  autoReadOnlyCommands: boolean;
}
export const DEFAULT_TOOL_SETTINGS: ToolSettings = { network: false, shell: false, autoReadOnlyCommands: false };
export const SETTING_KEYS = ["network", "shell", "autoReadOnlyCommands"] as const;
const file = (dataDir: string): string => join(dataDir, "tool-settings.json");

export function loadToolSettings(dataDir: string): ToolSettings {
  try {
    if (!existsSync(file(dataDir))) return { ...DEFAULT_TOOL_SETTINGS };
    const v = JSON.parse(readFileSync(file(dataDir), "utf8")) as Partial<ToolSettings>;
    return { network: v.network === true, shell: v.shell === true, autoReadOnlyCommands: v.autoReadOnlyCommands === true };
  } catch {
    return { ...DEFAULT_TOOL_SETTINGS };
  }
}

/** Only known keys with true/false are taken. Returns the new settings. */
export function saveToolSettings(dataDir: string, patch: unknown): ToolSettings {
  const cur = loadToolSettings(dataDir);
  const p = (patch && typeof patch === "object" ? patch : {}) as Record<string, unknown>;
  for (const k of SETTING_KEYS) if (typeof p[k] === "boolean") cur[k] = p[k] as boolean;
  if (!cur.shell) cur.autoReadOnlyCommands = false;
  mkdirSync(dirname(file(dataDir)), { recursive: true });
  const tmp = `${file(dataDir)}.tmp`;
  writeFileSync(tmp, JSON.stringify(cur, null, 2));
  renameSync(tmp, file(dataDir));
  return cur;
}
