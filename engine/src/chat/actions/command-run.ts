// "Run a command" from chat, step 2: start the confirmed command and watch it. It runs through the QA Lab's
// ProcessSupervisor (own process tree, ANSI stripped, every line masked, kill-tree on Stop). The rules in
// command-rules.ts have already allowed it; this file does not decide what is allowed.
//
//  - no keyboard input (stdin is closed), secret-like environment variables removed, one Cargo build job
//  - a time limit; a dev server (a "long-running" command) is left running after a short start-up wait, with Stop
//  - every run is written to <dataDir>/logs/commands-YYYY-MM-DD.jsonl (command, folder, who confirmed, exit code, time)

import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";
import { findOnPath } from "../../qa/full-qa-layers.ts";
import { maskOutgoing } from "../../mask/mask.ts";
import { ProcessSupervisor } from "../../qa/lab/lab-process.ts";
import type { KillTreeFn, SpawnFn } from "../../qa/lab/lab-process.ts";
import type { LabMarkers } from "../../qa/lab/lab-types.ts";
import type { CommandRules } from "./command-rules.ts";
import { scratchFileName } from "./command-rules.ts";

export type ShellKind = "powershell" | "bash";
const NO_MARKERS: LabMarkers = { ready: [], building: [], rebuild: [], error: [], panic: [] };
/** A dev server that was left running ends by itself after this long, so nothing is forgotten in the background. */
export const LONG_RUNNING_MAX_MS = 60 * 60_000;
/** Extra environment: nothing may wait for a keyboard, a pager or a colour terminal. */
const QUIET_ENV: Record<string, string> = { CI: "1", GIT_TERMINAL_PROMPT: "0", GIT_PAGER: "cat", PAGER: "cat", NO_COLOR: "1", GCM_INTERACTIVE: "never", npm_config_yes: "false" };

export interface CommandRequest {
  id: string;
  shell: ShellKind;
  /** The line shown to the person, or "(script)" when `script` is set. */
  command: string;
  script?: { ext: "ps1" | "sh"; content: string } | undefined;
  cwd: string;
  cwdLabel: string;
  cwdKind: "repo" | "scratch" | "named";
  scratchDir: string;
  timeoutMs: number;
  longRunning: boolean;
  confirmedBy: "owner" | "setting";
}

export interface CommandDeps {
  spawnFn?: SpawnFn;
  killTree?: KillTreeFn;
  now?: () => number;
  env?: NodeJS.ProcessEnv;
  /** Finds the shell program. Tests return a fixed name. */
  shellProgram?: (shell: ShellKind, env: NodeJS.ProcessEnv) => string | null;
  /** How long a dev server is watched before the chat gets its answer. */
  startupMs?: number;
}

export interface CommandOutcome {
  id: string;
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  stopped: boolean;
  startFailed: boolean;
  durationMs: number;
  lines: { stream: string; text: string }[];
  /** The process is still going (a dev server). Stop it with stopCommand(id). */
  stillRunning: boolean;
}

/** PowerShell on Windows; PowerShell 7 elsewhere. Bash is Git Bash, found beside the git program (never the WSL launcher in System32). */
export function defaultShellProgram(shell: ShellKind, env: NodeJS.ProcessEnv): string | null {
  if (shell === "powershell") return (process.platform === "win32" ? findOnPath(["powershell.exe"], env) : findOnPath(["pwsh"], env)) ?? findOnPath(["pwsh.exe", "pwsh"], env);
  const git = findOnPath(["git.exe", "git"], env);
  if (git) {
    for (const rel of [join("..", "..", "bin", "bash.exe"), join("..", "bin", "bash.exe"), join("..", "..", "usr", "bin", "bash.exe")]) {
      const p = join(dirname(git), rel);
      if (existsSync(p)) return p;
    }
  }
  const onPath = findOnPath(process.platform === "win32" ? ["bash.exe"] : ["bash"], env);
  // On Windows the bash on the path is often the WSL launcher; only trust one that is not under the system folder.
  if (onPath && process.platform === "win32" && /[\\/]system32[\\/]/i.test(onPath)) return null;
  return onPath;
}

export function buildArgv(req: Pick<CommandRequest, "shell" | "command" | "script" | "scratchDir" | "id">, program: string): { argv: string[]; scriptFile?: string } {
  if (req.script) {
    const file = join(req.scratchDir, scratchFileName(req.id, req.script.ext));
    return req.shell === "powershell"
      ? { argv: [program, "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file], scriptFile: file }
      : { argv: [program, "--noprofile", "--norc", file], scriptFile: file };
  }
  return req.shell === "powershell"
    ? { argv: [program, "-NoProfile", "-NonInteractive", "-Command", req.command] }
    : { argv: [program, "--noprofile", "--norc", "-c", req.command] };
}

// ---------- audit ----------

export interface CommandAudit {
  ts: string;
  id: string;
  command: string;
  folder: string;
  folderKind: string;
  shell: string;
  confirmedBy: string;
  exitCode: number | null;
  durationMs: number;
  timedOut: boolean;
  stopped: boolean;
  outputLines: number;
}

/** One JSON line per run. The command text is masked; the output is never written here. */
export function writeCommandAudit(dataDir: string, a: CommandAudit): string {
  const dir = join(dataDir, "logs");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `commands-${a.ts.slice(0, 10)}.jsonl`);
  const m = maskOutgoing(a.command);
  const row = { ...a, command: (m.ok ? m.text : "[command withheld: it looked like it held a secret]").slice(0, 500), sha256: createHash("sha256").update(a.command).digest("hex").slice(0, 16) };
  appendFileSync(file, JSON.stringify(row) + "\n", "utf8");
  return file;
}

// ---------- the live registry (so Stop works and a dev server can be found again) ----------

interface Live { sup: ProcessSupervisor; req: CommandRequest; stopped: boolean }
const live = new Map<string, Live>();
export const liveCommands = (): { id: string; command: string; folder: string }[] => [...live.values()].map((l) => ({ id: l.req.id, command: l.req.command, folder: l.req.cwdLabel }));

export async function stopCommand(id: string): Promise<{ found: boolean; ended: boolean }> {
  const l = live.get(id);
  if (!l) return { found: false, ended: true };
  l.stopped = true;
  const r = await l.sup.stop();
  return { found: true, ended: r.ended };
}

/** The kept output of a command that is still running (a dev server), or null. */
export function commandLines(id: string, tail = 60): { stream: string; text: string }[] | null {
  const l = live.get(id);
  return l ? l.sup.lines.slice(-tail).map((x) => ({ stream: x.stream, text: x.text })) : null;
}

const sleepMs = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Starts the command and resolves when it ends, is stopped, times out, or (a dev server) has been watched long enough. */
export async function runCommand(
  dataDir: string,
  rules: CommandRules,
  req: CommandRequest,
  deps: CommandDeps = {},
  hooks: { onLine?: (stream: string, text: string) => void; signal?: AbortSignal } = {},
): Promise<CommandOutcome> {
  const now = deps.now ?? Date.now;
  const env = deps.env ?? process.env;
  const t0 = now();
  const program = (deps.shellProgram ?? defaultShellProgram)(req.shell, env);
  const fail = (why: string): CommandOutcome => ({ id: req.id, exitCode: null, signal: null, timedOut: false, stopped: false, startFailed: true, durationMs: 0, lines: [{ stream: "stderr", text: why }], stillRunning: false });
  if (!program) return fail(req.shell === "bash" ? "Git Bash was not found on this computer, so a bash command cannot run." : "PowerShell was not found on this computer.");
  const { argv, scriptFile } = buildArgv(req, program);
  if (scriptFile && req.script) {
    // The script is written only now, after the person confirmed it, and only inside the scratch folder.
    mkdirSync(req.scratchDir, { recursive: true });
    writeFileSync(scriptFile, req.script.content, "utf8");
  }
  const sup = new ProcessSupervisor({
    markers: NO_MARKERS,
    maxLines: rules.limits.maxLines,
    validate: () => null,
    ...(deps.spawnFn ? { spawnFn: deps.spawnFn } : {}),
    ...(deps.killTree ? { killTree: deps.killTree } : {}),
    ...(deps.now ? { now: deps.now } : {}),
    onEvent: (e) => { if (e.kind === "line") hooks.onLine?.(e.stream, e.text); },
  });
  const entry: Live = { sup, req, stopped: false };
  live.set(req.id, entry);
  let timedOut = false;
  const audit = (): void => {
    live.delete(req.id);
    try {
      writeCommandAudit(dataDir, {
        ts: new Date(t0).toISOString(), id: req.id, command: req.script ? `(script) ${req.script.content.slice(0, 300)}` : req.command, folder: req.cwdLabel, folderKind: req.cwdKind, shell: req.shell,
        confirmedBy: req.confirmedBy === "owner" ? "the owner, in the app" : "the owner's read-only setting", exitCode: sup.exit?.code ?? null, durationMs: Math.max(0, now() - t0),
        timedOut, stopped: entry.stopped, outputLines: sup.seq,
      });
    } catch { /* the log is a record; a full disk must not turn a finished command into a failure */ }
  };
  try {
    sup.start(argv, req.cwd, QUIET_ENV, env);
  } catch (e) {
    live.delete(req.id);
    return fail(`Could not start: ${(e as Error).message}`);
  }
  void sup.waitExit().then(audit);

  const limit = req.longRunning ? LONG_RUNNING_MAX_MS : Math.min(req.timeoutMs, rules.limits.maxTimeoutSeconds * 1000);
  const limitTimer = setTimeout(() => { timedOut = true; void sup.stop(); }, limit);
  const onAbort = (): void => { entry.stopped = true; void sup.stop(); };
  hooks.signal?.addEventListener("abort", onAbort, { once: true });
  if (hooks.signal?.aborted) onAbort();
  let stillRunning = false;
  try {
    if (req.longRunning) {
      const startup = deps.startupMs ?? rules.limits.longRunningStartupSeconds * 1000;
      const ended = await Promise.race([sup.waitExit().then(() => true), sleepMs(startup).then(() => false)]);
      stillRunning = !ended && sup.running;
      if (stillRunning) {
        // Left running on purpose: the limit timer stays, the abort of this chat request must not kill it.
        hooks.signal?.removeEventListener("abort", onAbort);
        void sup.waitExit().then(() => clearTimeout(limitTimer));
      }
    } else {
      await sup.waitExit();
    }
  } finally {
    if (!stillRunning) { clearTimeout(limitTimer); hooks.signal?.removeEventListener("abort", onAbort); }
  }
  return {
    id: req.id, exitCode: sup.exit?.code ?? null, signal: sup.exit?.signal ?? null, timedOut, stopped: entry.stopped, startFailed: false,
    durationMs: Math.max(0, now() - t0), lines: sup.lines.map((l) => ({ stream: l.stream, text: l.text })), stillRunning,
  };
}
