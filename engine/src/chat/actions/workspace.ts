// The workspace of chat tools: the repos registered in REO (read only), the vault (read only), REO's scratch folder
// (read and write) and REO's reports folder (written by the document tools). Paths are written <name>/relative/path.
//
// A registered repo is NEVER written (AGENTS.md: REO reads other repos). That is the `readOnlyRepos` guardrail; a
// write there is refused outright, not offered for confirmation. REO's data folder holds keys and chats, so only the
// two named sub-folders are opened, never the rest of it.

import { existsSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { fileRoots, isSecretPath, resolveToolPath } from "../../tools/native/files.ts";
import { ToolError } from "../../tools/native/common.ts";
import type { GuardConfig } from "../../types.ts";
import { loadToolSettings } from "./tool-settings.ts";
import type { ToolCtx, ToolDeps } from "./tool-types.ts";
import { ToolRefusal } from "./tool-types.ts";

export const SCRATCH_ID = "scratch";
export const REPORTS_ID = "reports";
export const scratchDirOf = (cfg: GuardConfig): string => join(cfg.dataDir, "scratch");
export const reportsDirOf = (cfg: GuardConfig): string => join(cfg.dataDir, "reports", "files");

export function makeToolCtx(cfg: GuardConfig, over: Partial<ToolCtx> & { deps?: ToolDeps } = {}): ToolCtx {
  return {
    cfg, chatId: null, settings: loadToolSettings(cfg.dataDir), scratchDir: scratchDirOf(cfg), reportsDir: reportsDirOf(cfg),
    readOnlyRepos: true, deps: {}, confirmed: false, ...over,
  };
}

const inside = (root: string, target: string): boolean => {
  const rel = relative(root, target);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep));
};
const real = (p: string): string | null => { try { return realpathSync.native(p); } catch { return null; } };

export interface Resolved { rootId: string; root: string; full: string; shown: string; writable: boolean; exists: boolean }

/** Names a person can use in a path: repo ids, vault, scratch, reports. */
export const workspaceNames = (cfg: GuardConfig): string[] => [...fileRoots(cfg).map((r) => r.id), SCRATCH_ID, REPORTS_ID];

/**
 * Resolves <name>/relative/path. `forWrite` adds the rules for changing something: only scratch (and reports for the
 * document tools) accept it. `mustExist` false lets a new file be named.
 */
export function resolveWorkspacePath(ctx: ToolCtx, input: string, o: { forWrite?: boolean; mustExist?: boolean; allowReports?: boolean } = {}): Resolved {
  const parts = input.trim().replace(/\\/g, "/").replace(/\/+$/, "").split("/");
  const [id, ...rest] = parts;
  if (!id) throw new ToolRefusal(`Write paths as <name>/relative/path. Names: ${workspaceNames(ctx.cfg).join(", ")}.`);
  const own = id === SCRATCH_ID ? ctx.scratchDir : id === REPORTS_ID ? ctx.reportsDir : null;
  if (!own) {
    if (o.forWrite) {
      if (ctx.readOnlyRepos || id === "vault") {
        throw new ToolRefusal(`"${id}" is read only: REO never writes in your repos or the vault. Write in ${SCRATCH_ID}/ instead.`);
      }
    }
    try {
      const r = resolveToolPath(ctx.cfg, input);
      return { rootId: id, root: r.root, full: r.full, shown: r.shown, writable: false, exists: true };
    } catch (e) {
      if (e instanceof ToolError) throw new ToolRefusal(e.message);
      throw e;
    }
  }
  if (o.forWrite && id === REPORTS_ID && !o.allowReports) throw new ToolRefusal(`The reports folder is written by the document tools only. Use ${SCRATCH_ID}/ for files.`);
  if (rest.some((p) => p === "" || p === "." || p === ".." || p.includes(":") || p.includes("\0") || /[. ]$/.test(p))) {
    throw new ToolRefusal('Refused: the path must be plain and relative, without "..".');
  }
  if (isSecretPath(rest.join("/"))) throw new ToolRefusal("Refused: that file name may hold keys or credentials.");
  mkdirSync(own, { recursive: true });
  const realRoot = real(own);
  if (!realRoot) throw new ToolRefusal(`The ${id} folder is not available.`);
  const target = join(realRoot, ...rest);
  const exists = existsSync(target);
  const full = exists ? real(target) : target;
  if (!full || !inside(realRoot, full)) throw new ToolRefusal("Refused: that path leads outside the allowed folder.");
  if (exists && !o.forWrite && o.mustExist !== false) { /* readable */ }
  if (o.mustExist !== false && !exists) throw new ToolRefusal("No such file or folder.");
  if (exists && o.forWrite && statSync(full).isDirectory()) throw new ToolRefusal("That is a folder, not a file.");
  return { rootId: id, root: realRoot, full, shown: [id, ...rest].join("/"), writable: true, exists };
}
