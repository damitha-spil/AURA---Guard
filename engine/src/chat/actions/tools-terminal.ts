// Terminal tools: run_shell, process_start, process_manage. REO composes or receives a command, shows the exact text and
// the working folder, and runs it only after the person confirms. Off until the owner turns "Terminal" on. The rules
// (blocked, read-only list, folder limit) are in command-rules.ts and qa/command-rules.json; the process handling is in
// command-run.ts. See docs/adr/004-chat-actions.md.

import { randomBytes } from "node:crypto";
import { safeGitTry } from "../../repos/safe-git.ts";
import type { CardRow, ChatCard } from "./chat-card.ts";
import { clip } from "./chat-card.ts";
import { commandLines, liveCommands, runCommand, stopCommand } from "./command-run.ts";
import type { CommandOutcome, CommandRequest, ShellKind } from "./command-run.ts";
import { classifyCommand, isLongRunning, loadCommandRules, resolveWorkingFolder } from "./command-rules.ts";
import type { CommandRules, FolderResult, Verdict } from "./command-rules.ts";
import { argText, ToolRefusal } from "./tool-types.ts";
import type { ToolCtx, ToolDef, ToolPreview, ToolResult } from "./tool-types.ts";

export const SHELL_OFF = "Running commands is switched off. Turn on Terminal in the Tools page first.";
export const MAX_SCRIPT_CHARS = 20_000;

const defaultGit = {
  branch: async (cwd: string): Promise<string | null> => (await safeGitTry(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]))?.trim() || null,
  dirty: async (cwd: string): Promise<boolean | null> => { const s = await safeGitTry(cwd, ["status", "--porcelain"]); return s === null ? null : s.trim().length > 0; },
};

export interface Planned { req: CommandRequest; verdict: Verdict; folder: Extract<FolderResult, { ok: true }>; rules: CommandRules }

/** Everything the person must see, and the verdict, from the raw arguments. Throws ToolRefusal when it must not run. */
export async function planCommand(args: Record<string, unknown>, ctx: ToolCtx, o: { longRunning?: boolean } = {}): Promise<Planned> {
  if (!ctx.settings.shell) throw new ToolRefusal(SHELL_OFF);
  const rules = loadCommandRules(ctx.cfg.root);
  const script = typeof args["script"] === "string" ? (args["script"] as string).slice(0, MAX_SCRIPT_CHARS + 1) : "";
  const command = argText(args, "command", rules.limits.maxCommandChars + 1).trim();
  if (!script && !command) throw new ToolRefusal('Give a "command" (or a "script") to run.');
  if (command.length > rules.limits.maxCommandChars || script.length > MAX_SCRIPT_CHARS) throw new ToolRefusal("That command is too long.");
  const shell: ShellKind = args["shell"] === "bash" ? "bash" : args["shell"] === "powershell" ? "powershell" : process.platform === "win32" ? "powershell" : "bash";
  const folder = resolveWorkingFolder({
    repos: ctx.cfg.repos.map((r) => ({ id: r.id, path: r.path })), scratchDir: ctx.scratchDir,
    repoId: typeof args["repo"] === "string" && args["repo"] ? (args["repo"] as string) : undefined,
    path: typeof args["path"] === "string" && args["path"] ? (args["path"] as string) : undefined,
    messageText: ctx.userText ?? "", ...(ctx.deps.env ? { env: ctx.deps.env } : {}),
  });
  if (!folder.ok) throw new ToolRefusal(folder.why);
  const text = script || command;
  const git = ctx.deps.git ?? defaultGit;
  const verdict = await classifyCommand(rules, text, {
    cwd: folder.cwd, cwdKind: folder.kind, scratchDir: ctx.scratchDir, autoReadOnly: ctx.settings.autoReadOnlyCommands,
    fromModel: args["fromModel"] === true,
    currentBranch: () => git.branch(folder.cwd), isDirty: () => git.dirty(folder.cwd),
  });
  if (verdict.verdict === "blocked") throw new ToolRefusal(`Not run: ${verdict.why}`);
  const wanted = Number(args["timeoutSeconds"]);
  const seconds = Number.isFinite(wanted) && wanted > 0 ? Math.min(wanted, rules.limits.maxTimeoutSeconds) : rules.limits.timeoutSeconds;
  const req: CommandRequest = {
    id: randomBytes(8).toString("hex"), shell, command: script ? "(script)" : command,
    ...(script ? { script: { ext: shell === "powershell" ? "ps1" : "sh", content: script } } : {}),
    cwd: folder.cwd, cwdLabel: folder.label, cwdKind: folder.kind, scratchDir: ctx.scratchDir,
    timeoutMs: Math.round(seconds * 1000), longRunning: o.longRunning === true || isLongRunning(rules, text), confirmedBy: "owner",
  };
  return { req, verdict, folder, rules };
}

export function commandPreview(p: Planned): ToolPreview {
  const shown = p.req.script ? p.req.script.content : p.req.command;
  const reasons = p.verdict.verdict === "confirm" ? p.verdict.reasons.join("; ") : p.verdict.verdict === "auto" ? p.verdict.why : "";
  return {
    what: `Run this ${p.req.shell === "powershell" ? "PowerShell" : "bash"} ${p.req.script ? "script" : "command"} on this PC${p.req.longRunning ? " and leave it running (Stop ends it)" : ""}`,
    where: `${p.folder.label} (${p.folder.cwd})`,
    sends: {
      [p.req.script ? "script" : "command"]: shown, shell: p.req.shell, folder: p.folder.cwd, timeout: p.req.longRunning ? "stays running until you stop it, at most one hour" : `${Math.round(p.req.timeoutMs / 1000)} seconds`,
      environment: "secret-like variables removed; no keyboard input", why: reasons,
    },
    ...(p.verdict.verdict === "auto" ? { skipConfirm: true } : {}),
  };
}

// ---------- the plain-words explanation ----------

export function explainCommand(o: { command: string; out: Pick<CommandOutcome, "exitCode" | "timedOut" | "stopped" | "startFailed" | "lines">; timeoutSeconds: number }): { explain: string; next: string[] } {
  const { out } = o;
  const text = out.lines.map((l) => l.text).join("\n");
  if (out.startFailed) return { explain: "The command could not start. " + (out.lines[0]?.text ?? ""), next: ["Check that the shell is installed, or ask me to use the other shell."] };
  if (out.stopped) return { explain: "You stopped it before it finished, so the output above is only part of it.", next: ["Ask me to run it again if you still need the result."] };
  if (out.timedOut) return { explain: `It ran longer than ${o.timeoutSeconds} seconds, so I stopped it. The output above is what it printed before that.`, next: ["Run it again with a longer time limit, or split it into smaller steps."] };
  if (out.exitCode === 0) {
    if (/\bnothing to commit, working tree clean\b/i.test(text)) return { explain: "It finished without errors. The repo has no uncommitted changes.", next: ["Ask me to show the recent commits or the open pull requests."] };
    if (/\bChanges not staged|Untracked files|Changes to be committed/i.test(text)) return { explain: "It finished without errors. The repo has uncommitted changes, listed above.", next: ["Ask me to show the diff, or explain what changed."] };
    if (/\b(?:\d+ passed|test result: ok|all tests passed|tests? passed)\b/i.test(text)) return { explain: "It finished without errors and the tests passed.", next: ["Ask me to run the type check or the web build next."] };
    return { explain: text.trim() ? "It finished without errors. The output is above." : "It finished without errors and printed nothing.", next: [] };
  }
  const code = out.exitCode === null ? "no exit code" : `exit code ${out.exitCode}`;
  if (/is not recognized|command not found|No such file or directory|cannot find the path|ENOENT/i.test(text)) return { explain: `It failed (${code}): a program or file it needs was not found.`, next: ["Check the spelling and the folder, or ask me to look for the file first."] };
  if (/permission denied|access is denied|EACCES|EPERM/i.test(text)) return { explain: `It failed (${code}): Windows or the folder did not allow it.`, next: ["I will not work around permissions. Check the folder rights yourself."] };
  if (/not a git repository/i.test(text)) return { explain: `It failed (${code}): the folder is not a git repository.`, next: ["Tell me which registered repo to use."] };
  if (/\b(?:\d+ failed|test result: FAILED|FAIL\b|AssertionError|error TS\d+|error\[E\d+\])/.test(text)) return { explain: `It failed (${code}). The output names a failing test or a compile error.`, next: ["Ask me to explain the first error, or to open the file it names."] };
  return { explain: `It failed (${code}). The last lines of the output are above.`, next: ["Ask me to explain the error, or try a smaller command."] };
}

// ---------- cards ----------

const cardOf = (p: Planned, status: ChatCard["status"], lines: { stream: string; text: string }[], exit: number | null, extra: Partial<ChatCard> = {}): ChatCard => {
  const cap = p.rules.limits.cardLines;
  const all = lines.slice(-cap).map((l) => clip(l.text, p.rules.limits.cardLineChars));
  const rows: CardRow[] = [];
  return {
    kind: "command", title: p.req.script ? "Script" : clip(p.req.command, 120), status, rows,
    facts: [{ label: "Folder", value: p.folder.label }, { label: "Shell", value: p.req.shell === "powershell" ? "PowerShell" : "bash" }],
    output: { exitCode: exit, tail: all.slice(-12), all, truncated: lines.length > cap },
    ...(status === "running" ? { stoppable: { kind: "command" as const, id: p.req.id } } : {}),
    ...extra,
  };
};

async function execute(p: Planned, ctx: ToolCtx): Promise<ToolResult> {
  const lines: { stream: string; text: string }[] = [];
  let last = 0;
  const emit = (): void => { ctx.onProgress?.(cardOf(p, "running", lines, null)); };
  emit();
  const confirmedBy = p.verdict.verdict === "auto" && !ctx.confirmed ? "setting" : "owner";
  const out = await runCommand(ctx.cfg.dataDir, p.rules, { ...p.req, confirmedBy }, ctx.deps.command ?? {}, {
    signal: ctx.signal,
    onLine: (stream, text) => { lines.push({ stream, text }); if (Date.now() - last > 300) { last = Date.now(); emit(); } },
  });
  const seconds = Math.round(p.req.timeoutMs / 1000);
  if (out.stillRunning) {
    const card = cardOf(p, "running", out.lines, null, {
      explain: "It is still running in the background (this looks like a dev server or a watcher). Press Stop to end it.",
      next: ["Ask me to show its latest output, or to stop it."],
    });
    return { ok: true, text: `Started and still running (id ${p.req.id}). Latest output:\n${out.lines.slice(-10).map((l) => l.text).join("\n")}`, card };
  }
  const { explain, next } = explainCommand({ command: p.req.command, out, timeoutSeconds: seconds });
  const status = out.stopped ? "stopped" : out.exitCode === 0 ? "done" : "failed";
  const card = cardOf(p, status, out.lines, out.exitCode, {
    facts: [
      { label: "Exit code", value: out.exitCode === null ? "none" : String(out.exitCode), tone: out.exitCode === 0 ? "good" : "bad" },
      { label: "Time", value: `${(out.durationMs / 1000).toFixed(1)} s` }, { label: "Folder", value: p.folder.label },
    ],
    explain, next,
  });
  return { ok: out.exitCode === 0, text: `${explain}\n${out.lines.slice(-30).map((l) => l.text).join("\n")}`, card };
}

const SHELL_INPUTS = [
  { name: "command", type: "text" as const, required: false, about: "The exact command line. Or give a script instead." },
  { name: "script", type: "text" as const, required: false, about: "A short script. Saved in REO's scratch folder only after you confirm." },
  { name: "shell", type: "text" as const, required: false, about: "powershell (default on Windows) or bash (Git Bash)." },
  { name: "repo", type: "text" as const, required: false, about: "A repo registered in REO to run in. Without it, REO's scratch folder." },
  { name: "path", type: "text" as const, required: false, about: "A folder path. Used outside REO's folders only if you typed it yourself." },
  { name: "timeoutSeconds", type: "number" as const, required: false, about: "Time limit. Default 120, at most 900." },
];

const runShell: ToolDef = {
  id: "run_shell", group: "terminal", title: "Run a command", risk: "changes-data", gate: "shell", confirm: true,
  description: "Write a command (PowerShell or bash) from your request, show it, and run it after you confirm.",
  more: "Shows the exact command and folder first. Runs only in a repo registered in REO or REO's scratch folder (a folder you type yourself needs your confirmation and a warning). Has a time limit, secret-like environment variables are removed, there is no keyboard input, and the output is masked and streamed. Blocked even with confirm: force pushes without --force-with-lease, pushes or commits to main or master, git reset --hard or clean -fdx on a repo with uncommitted work, recursive deletes outside scratch, disk, registry, service, firewall and account changes, piping a download into a shell, and reading secret stores or token variables. Read-only commands from a short list (git status/log/diff/branch, ls/dir, cat/type, npm and cargo test/check) may skip the question only if you turn that on. Every run is written to the audit log.",
  inputs: SHELL_INPUTS,
  prepare: async (args, ctx) => commandPreview(await planCommand(args, ctx)),
  run: async (args, ctx) => {
    const p = await planCommand(args, ctx);
    if (!ctx.confirmed && p.verdict.verdict !== "auto") throw new ToolRefusal("The person has not confirmed this command.");
    return execute(p, ctx);
  },
};

const processStart: ToolDef = {
  id: "process_start", group: "terminal", title: "Start a long-running process", risk: "changes-data", gate: "shell", confirm: true,
  description: "Start a dev server or a watcher and leave it running, with a Stop button.",
  more: "Same rules as Run a command. REO watches the first seconds of output, then answers and leaves the process running. Stop it from the card or ask me to stop it. It ends by itself after one hour. Never starts without your confirmation.",
  inputs: SHELL_INPUTS.filter((i) => i.name !== "timeoutSeconds"),
  prepare: async (args, ctx) => commandPreview(await planCommand(args, ctx, { longRunning: true })),
  run: async (args, ctx) => {
    const p = await planCommand(args, ctx, { longRunning: true });
    if (!ctx.confirmed) throw new ToolRefusal("The person has not confirmed this command.");
    return execute(p, ctx);
  },
};

const processManage: ToolDef = {
  id: "process_manage", group: "terminal", title: "See or stop running processes", risk: "changes-data", gate: "shell", confirm: false,
  description: "List the processes REO started, show their latest output, or stop one.",
  more: "Only processes REO itself started from chat. Stopping ends the whole process tree. It never touches other programs on the PC.",
  inputs: [
    { name: "action", type: "text", required: true, about: "list, output or stop." },
    { name: "id", type: "text", required: false, about: "The process id from the list." },
  ],
  run: async (args, ctx) => {
    if (!ctx.settings.shell) throw new ToolRefusal(SHELL_OFF);
    const action = argText(args, "action", 20);
    const id = argText(args, "id", 40);
    if (action === "list" || !action) {
      const all = liveCommands();
      return { ok: true, text: all.length ? all.map((c) => `${c.id}: ${c.command} (${c.folder})`).join("\n") : "No processes started from chat are running.",
        card: { kind: "processes", title: "Processes started from chat", status: "info", rows: all.map((c) => ({ text: clip(c.command, 120), detail: `${c.folder} · id ${c.id}` })), summary: all.length ? undefined : "None are running." } };
    }
    if (!id) throw new ToolRefusal('Give the "id" of the process.');
    if (action === "output") {
      const l = commandLines(id);
      return l ? { ok: true, text: l.map((x) => x.text).join("\n") || "(no output yet)" } : { ok: false, text: "No such running process." };
    }
    if (action === "stop") {
      const r = await stopCommand(id);
      return r.found ? { ok: r.ended, text: r.ended ? "Stopped." : "Asked it to stop, but it has not ended yet." } : { ok: false, text: "No such running process." };
    }
    throw new ToolRefusal("The action must be list, output or stop.");
  },
};

export const TERMINAL_TOOLS: ToolDef[] = [runShell, processStart, processManage];
