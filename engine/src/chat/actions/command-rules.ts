// "Run a command" from chat: which commands are blocked, which may run without asking (only when the owner turned
// that on), and which folders a command may run in. The rules are data (qa/command-rules.json, plus the company's
// own qa/command-rules.local.json); this file only reads and applies them. See docs/adr/004-chat-actions.md.
//
// The blocklist is a seat belt, not a sandbox. The layers that matter are: the person confirms the exact command and
// folder, the folder is limited, secret-like environment variables are removed, and there is no keyboard input.

import { existsSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { GUARD_ROOT } from "../../config.ts";

export interface BlockRule { id: string; pattern: string; why: string }
export interface ReadOnlyEntry { program: string; subcommands?: string[]; argLists?: string[][]; blockedFlags?: string[] }
export interface CommandRulesFile {
  version: 1;
  protectedBranches: string[];
  branchWriteSubcommands: string[];
  dirtyGuarded: BlockRule[];
  blocked: BlockRule[];
  scratchOnlyDeletes: BlockRule[];
  readOnly: ReadOnlyEntry[];
  longRunning: string[];
  limits: { timeoutSeconds: number; maxTimeoutSeconds: number; longRunningStartupSeconds: number; maxLines: number; cardLines: number; cardLineChars: number; maxCommandChars: number; maxScriptChars: number };
}

interface Compiled { id: string; re: RegExp; why: string }
export interface CommandRules extends Omit<CommandRulesFile, "blocked" | "dirtyGuarded" | "scratchOnlyDeletes" | "longRunning"> {
  blocked: Compiled[];
  dirtyGuarded: Compiled[];
  scratchOnlyDeletes: Compiled[];
  longRunning: RegExp[];
}

const compileList = (list: BlockRule[] | undefined): Compiled[] => (list ?? []).flatMap((r) => {
  try { return [{ id: r.id, re: new RegExp(r.pattern, "i"), why: r.why }]; } catch { return []; }
});
const readJson = (file: string): Partial<CommandRulesFile> => {
  try { return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Partial<CommandRulesFile>) : {}; } catch { return {}; }
};

/** Shipped rules plus the company's own (qa/command-rules.local.json). Lists are added to, never replaced; limits are taken from the shipped file. */
export function loadCommandRules(root: string = GUARD_ROOT): CommandRules {
  const base = { ...readJson(join(GUARD_ROOT, "qa", "command-rules.json")) } as CommandRulesFile;
  const mine = readJson(join(root, "qa", "command-rules.local.json"));
  const more = <T>(a: T[] | undefined, b: T[] | undefined): T[] => [...(a ?? []), ...(b ?? [])];
  return {
    version: 1,
    protectedBranches: more(base.protectedBranches, mine.protectedBranches),
    branchWriteSubcommands: more(base.branchWriteSubcommands, mine.branchWriteSubcommands),
    dirtyGuarded: compileList(more(base.dirtyGuarded, mine.dirtyGuarded)),
    blocked: compileList(more(base.blocked, mine.blocked)),
    scratchOnlyDeletes: compileList(more(base.scratchOnlyDeletes, mine.scratchOnlyDeletes)),
    readOnly: more(base.readOnly, mine.readOnly),
    longRunning: more(base.longRunning, mine.longRunning).flatMap((s) => { try { return [new RegExp(s, "i")]; } catch { return []; } }),
    limits: base.limits,
  };
}

// ---------- the verdict ----------

export type Verdict =
  | { verdict: "blocked"; rule: string; why: string }
  | { verdict: "confirm"; reasons: string[] }
  | { verdict: "auto"; why: string };

export interface ClassifyContext {
  cwd: string;
  cwdKind: "repo" | "scratch" | "named";
  scratchDir: string;
  /** The owner's setting: read-only commands from the built-in list run without asking. Default off. */
  autoReadOnly: boolean;
  /** A command a model composed is never run without asking, even when it looks read-only. */
  fromModel?: boolean;
  currentBranch?: () => Promise<string | null>;
  isDirty?: () => Promise<boolean | null>;
}

const SIMPLE_BREAKERS = /[;&|><`\n\r]|\$\(|\$\{|\$env:/i;

/** Splits on spaces; a quoted piece stays whole. Returns null when a quote is left open. */
export function tokenize(line: string): string[] | null {
  const out: string[] = [];
  let cur = "";
  let quote: string | null = null;
  let any = false;
  for (const ch of line) {
    if (quote) { if (ch === quote) quote = null; else cur += ch; continue; }
    if (ch === "'" || ch === '"') { quote = ch; any = true; continue; }
    if (/\s/.test(ch)) { if (cur || any) { out.push(cur); cur = ""; any = false; } continue; }
    cur += ch;
  }
  if (quote) return null;
  if (cur || any) out.push(cur);
  return out;
}

const programName = (t: string): string => t.toLowerCase().replace(/\.(?:exe|cmd|bat)$/, "");
const looksOutsideFolder = (arg: string): boolean => /(?:^|[\\/])\.\.(?:[\\/]|$)|^~|^[a-z]:|^[\\/]|^\\\\|%|\$/i.test(arg);

/** The git subcommand of a command line ("git -C x push origin" gives "push"), or null. */
export function gitSubcommand(text: string): string | null {
  const m = /\bgit\s+((?:-[A-Za-z]+(?:\s+(?!-)\S+)?\s+|--[\w-]+(?:=\S+)?\s+)*)([a-z][a-z-]*)/i.exec(text);
  return m ? m[2]!.toLowerCase() : null;
}

/** True when the line is ONE simple command that is on the read-only list and cannot reach outside its folder. */
export function isReadOnlyCommand(rules: CommandRules, text: string): boolean {
  if (SIMPLE_BREAKERS.test(text)) return false;
  const t = tokenize(text.trim());
  if (!t || t.length === 0) return false;
  const prog = programName(t[0]!);
  const entry = rules.readOnly.find((e) => e.program.toLowerCase() === prog);
  if (!entry) return false;
  const args = t.slice(1);
  if (prog === "git") {
    const sub = args[0]?.toLowerCase();
    if (!sub || !entry.subcommands?.includes(sub)) return false;
    const rest = args.slice(1);
    const blocked = (entry.blockedFlags ?? []).map((f) => f.toLowerCase());
    if (rest.some((a) => blocked.includes(a.toLowerCase()) || a.toLowerCase().startsWith("--output=") || a.toLowerCase().startsWith("--upload-pack"))) return false;
    // branch and remote only list when no name is given; a name would create or change something.
    if ((sub === "branch" || sub === "remote") && rest.some((a) => !a.startsWith("-"))) return false;
    if (rest.some(looksOutsideFolder)) return false;
    return true;
  }
  if (entry.argLists) return entry.argLists.some((l) => l.length === args.length && l.every((x, i) => x === args[i]));
  if (entry.subcommands) {
    const sub = args[0]?.toLowerCase();
    if (!sub || !entry.subcommands.includes(sub)) return false;
    return args.slice(1).every((a) => a.startsWith("-") && !/^--(?:manifest-path|target-dir|config)/i.test(a));
  }
  // ls, dir, cat, type, get-content: paths stay inside the working folder.
  return !args.some((a) => (a.startsWith("-") && /^-(?:path|literalpath)$/i.test(a)) || looksOutsideFolder(a));
}

const absolutePathsIn = (text: string): string[] => text.match(/[A-Za-z]:[\\/][^\s"'|;&]*|(?:^|[\s"'=])\/[^\s"'|;&]*/g)?.map((s) => s.replace(/^[\s"'=]+/, "")) ?? [];

export const isInside = (parent: string, child: string): boolean => {
  const norm = (p: string): string => { const r = resolve(p); try { return realpathSync(r); } catch { return r; } };
  const rel = relative(norm(parent), norm(child));
  if (rel === "") return true;
  return !rel.startsWith("..") && !isAbsolute(rel) && (process.platform !== "win32" || !/^[a-z]:/i.test(rel));
};

export async function classifyCommand(rules: CommandRules, text: string, ctx: ClassifyContext): Promise<Verdict> {
  const cmd = text.trim();
  if (!cmd) return { verdict: "blocked", rule: "empty", why: "There is no command to run." };
  if (cmd.length > rules.limits.maxScriptChars || cmd.includes("\0")) return { verdict: "blocked", rule: "too-long", why: "That command is too long or holds unreadable characters." };

  for (const r of rules.blocked) if (r.re.test(cmd)) return { verdict: "blocked", rule: r.id, why: r.why };

  const reasons: string[] = [];
  for (const r of rules.dirtyGuarded) {
    if (!r.re.test(cmd)) continue;
    const dirty = await ctx.isDirty?.().catch(() => null) ?? null;
    if (dirty !== false) return { verdict: "blocked", rule: r.id, why: `${r.why}, and this repo has uncommitted work (or I could not tell).` };
    reasons.push(`${r.why}; this repo has no uncommitted work`);
  }

  const sub = /\bgit\b/i.test(cmd) ? gitSubcommand(cmd) : null;
  if (sub && rules.branchWriteSubcommands.includes(sub)) {
    const branch = await ctx.currentBranch?.().catch(() => null) ?? null;
    if (branch && rules.protectedBranches.includes(branch.toLowerCase())) return { verdict: "blocked", rule: "write-on-protected-branch", why: `This repo is on ${branch}. Nothing is committed or pushed to ${rules.protectedBranches.join(" or ")} from here.` };
    reasons.push(`git ${sub} changes the repo's history`);
  }

  for (const r of rules.scratchOnlyDeletes) {
    if (!r.re.test(cmd)) continue;
    const outside = absolutePathsIn(cmd).some((p) => !isInside(ctx.scratchDir, p));
    if (ctx.cwdKind !== "scratch" || /(?:^|[\\/\s])\.\.(?:[\\/\s]|$)|~|\$|%/.test(cmd) || outside) return { verdict: "blocked", rule: r.id, why: r.why };
    reasons.push("deletes inside REO's scratch folder");
  }

  if (ctx.autoReadOnly && !ctx.fromModel && ctx.cwdKind === "repo" && reasons.length === 0 && isReadOnlyCommand(rules, cmd)) {
    return { verdict: "auto", why: "a read-only command from the built-in list, in a registered repo, and you turned this on in settings" };
  }
  if (ctx.cwdKind === "named") reasons.push("the folder is outside the repos and scratch folder REO knows");
  if (reasons.length === 0) reasons.push(isReadOnlyCommand(rules, cmd) ? "it only reads, but running commands is set to ask first" : "it can change files or state");
  return { verdict: "confirm", reasons };
}

export function isLongRunning(rules: CommandRules, text: string): boolean {
  return rules.longRunning.some((r) => r.test(text));
}

// ---------- the working folder ----------

export type FolderResult =
  | { ok: true; cwd: string; kind: "repo" | "scratch" | "named"; label: string }
  | { ok: false; why: string };

export interface FolderInput {
  repos: { id: string; path: string }[];
  scratchDir: string;
  repoId?: string | undefined;
  /** A folder path. Outside REO's folders it is used only when the person typed it in their message. */
  path?: string | undefined;
  messageText: string;
  env?: NodeJS.ProcessEnv;
}

/** Repos registered in REO, REO's scratch folder, or a path the person named themselves. Nothing else. */
export function resolveWorkingFolder(i: FolderInput): FolderResult {
  if (i.repoId) {
    const r = i.repos.find((x) => x.id.toLowerCase() === i.repoId!.toLowerCase());
    if (!r) return { ok: false, why: `There is no repository called "${i.repoId}" in REO's settings.` };
    if (!existsSync(r.path)) return { ok: false, why: `The folder of ${r.id} is not on this computer.` };
    return { ok: true, cwd: resolve(r.path), kind: "repo", label: r.id };
  }
  if (!i.path) return { ok: true, cwd: resolve(i.scratchDir), kind: "scratch", label: "REO's scratch folder" };
  if (!isAbsolute(i.path) || i.path.includes("\0")) return { ok: false, why: "Give the full path of the folder." };
  const p = resolve(i.path);
  for (const r of i.repos) if (isInside(r.path, p)) return { ok: true, cwd: p, kind: "repo", label: r.id };
  if (isInside(i.scratchDir, p)) return { ok: true, cwd: p, kind: "scratch", label: "REO's scratch folder" };
  const named = i.messageText.toLowerCase().replace(/\//g, "\\").includes(i.path.toLowerCase().replace(/\//g, "\\").replace(/[\\]+$/, ""));
  if (!named) return { ok: false, why: "That folder is not one of the repos in REO's settings or its scratch folder. Name the full path yourself if you want me to use it." };
  const sys = [(i.env ?? process.env)["SystemRoot"], (i.env ?? process.env)["windir"]].filter((x): x is string => !!x);
  const isRoot = resolve(p, "..") === p;
  if (isRoot || sys.some((s) => isInside(s, p))) return { ok: false, why: "I do not run commands in a drive root or the system folder." };
  if (!existsSync(p)) return { ok: false, why: "That folder does not exist on this computer." };
  return { ok: true, cwd: p, kind: "named", label: "a folder outside REO's repos" };
}

/** A file name safe to put inside the scratch folder (no folders, no dots at the start). */
export const scratchFileName = (id: string, ext: "ps1" | "sh"): string => `${id.replace(/[^a-z0-9-]/gi, "").slice(0, 40) || "script"}.${ext}`;
