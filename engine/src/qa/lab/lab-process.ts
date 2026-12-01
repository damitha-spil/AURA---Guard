// QA Lab phase 2: run the app's development command, stream its output, and know what state it is in.
// One confirmed command, an argument list (no shell), its own process tree, secret-like environment
// variables removed, every line masked before it is shown or saved. See docs/adr/003-qa-lab-runs-the-app.md.

import { execFile, spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { GUARD_ROOT } from "../../config.ts";
import { maskOutgoing } from "../../mask/mask.ts";
import { ALLOWED_PROGRAMS } from "./lab-learn.ts";
import type { LabMarkers, LineStream, ProcessEvent, ProcessFinding, ProcessState } from "./lab-types.ts";

/** Lines kept in memory (the saved terminal.log keeps all of them, up to MAX_LOG_BYTES). */
export const MAX_KEPT_LINES = 2_000;
/** Longest line kept; a runaway progress bar cannot fill memory. */
export const MAX_LINE_CHARS = 2_000;
/** Safety limit on the saved log of one run. */
export const MAX_LOG_BYTES = 20 * 1024 * 1024;
export const MAX_FINDINGS = 100;
/** How long Stop waits for the process tree to end before it says so. */
export const STOP_WAIT_MS = 10_000;
/** The child gets one build job unless the owner set a value: this PC runs out of memory in parallel Rust builds. */
export const MEMORY_SAFE_ENV: Record<string, string> = { CARGO_BUILD_JOBS: "1" };
const SECRET_ENV = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|(?:^|_)PAT$/i;
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

export const WITHHELD_LINE = "[line withheld: it looked like a secret]";

// ---------- markers ----------

const EMPTY: LabMarkers = { ready: [], building: [], rebuild: [], error: [], panic: [] };
function readMarkers(file: string): Partial<LabMarkers> {
  if (!existsSync(file)) return {};
  try { return JSON.parse(readFileSync(file, "utf8")) as Partial<LabMarkers>; } catch { return {}; }
}
/** Shipped markers plus the company's own (qa/lab-markers.local.json). Lists are added, never replaced. */
export function loadMarkers(root: string): LabMarkers {
  const mine = join(root, "qa", "lab-markers.json");
  const base = { ...EMPTY, ...readMarkers(existsSync(mine) ? mine : join(GUARD_ROOT, "qa", "lab-markers.json")) };
  const extra = readMarkers(join(root, "qa", "lab-markers.local.json"));
  const merged = (k: keyof LabMarkers): string[] => [...(base[k] ?? []), ...(extra[k] ?? [])].filter((s) => typeof s === "string");
  return { ready: merged("ready"), building: merged("building"), rebuild: merged("rebuild"), error: merged("error"), panic: merged("panic") };
}
const compile = (list: string[]): RegExp[] => list.flatMap((s) => { try { return [new RegExp(s, "i")]; } catch { return []; } });

// ---------- command and environment ----------

export function validateCommand(argv: unknown): string | null {
  if (!Array.isArray(argv) || argv.length === 0 || argv.length > 20 || argv.some((a) => typeof a !== "string" || a.length > 300 || a.includes("\0"))) return "The command is not a short list of arguments.";
  const prog = String(argv[0]).toLowerCase().replace(/\.(?:cmd|exe|bat)$/, "");
  if (/[\\/]/.test(prog)) return "The program must be a bare name, not a path.";
  if (!(ALLOWED_PROGRAMS as readonly string[]).includes(prog)) return `"${argv[0]}" is not an allowed program (${ALLOWED_PROGRAMS.join(", ")}).`;
  return null;
}

export function childEnv(base: NodeJS.ProcessEnv, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(base)) if (!SECRET_ENV.test(k)) out[k] = v;
  for (const [k, v] of Object.entries(MEMORY_SAFE_ENV)) if (out[k] === undefined) out[k] = v;
  return { ...out, ...extra };
}

// ---------- the supervisor ----------

export interface ChildLike {
  pid?: number | undefined;
  stdout?: NodeJS.ReadableStream | null | undefined;
  stderr?: NodeJS.ReadableStream | null | undefined;
  on(event: "exit", cb: (code: number | null, signal: string | null) => void): unknown;
  on(event: "error", cb: (e: Error) => void): unknown;
  kill(): boolean;
}
export type SpawnFn = (program: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv }) => ChildLike;
export type KillTreeFn = (child: ChildLike) => Promise<void>;

export const defaultSpawn: SpawnFn = (program, args, opts) =>
  spawn(program, args, { cwd: opts.cwd, env: opts.env, windowsHide: true, shell: false, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });

/** Ends the whole tree: on Windows the dev command starts the app as a grandchild, so killing only the parent leaves it open. */
export const defaultKillTree: KillTreeFn = async (child) => {
  if (!child.pid) { child.kill(); return; }
  if (process.platform === "win32") {
    await new Promise<void>((done) => { execFile("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true }, () => done()); });
  } else {
    try { process.kill(-child.pid, "SIGTERM"); } catch { child.kill(); }
  }
};

export interface SupervisorOptions {
  markers: LabMarkers;
  onEvent?: (e: ProcessEvent) => void;
  spawnFn?: SpawnFn;
  killTree?: KillTreeFn;
  now?: () => number;
  /** Where the masked output is also written. */
  logFile?: string;
  /** Replaces the QA Lab's short list of programs. The chat's "run a command" action checks its own rules before it gets here. */
  validate?: (argv: string[]) => string | null;
  maxLines?: number;
}

export class ProcessSupervisor {
  state: ProcessState = "stopped";
  readonly lines: { seq: number; stream: LineStream; text: string }[] = [];
  readonly findings: ProcessFinding[] = [];
  readonly timeline: { state: ProcessState; reason: string; at: number }[] = [];
  exit: { code: number | null; signal: string | null } | null = null;
  /** A ready marker was seen in the output (the QA MCP still has to answer). */
  readyHint = false;
  seq = 0;
  private child: ChildLike | null = null;
  private stopping = false;
  private logBytes = 0;
  private exited: Promise<void> = Promise.resolve();
  private readonly o: SupervisorOptions;
  private readonly rx: Record<keyof LabMarkers, RegExp[]>;
  private readonly now: () => number;
  private readonly carry: Record<LineStream, string> = { stdout: "", stderr: "" };
  private readonly seenFindings = new Set<string>();

  constructor(o: SupervisorOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
    this.rx = { ready: compile(o.markers.ready), building: compile(o.markers.building), rebuild: compile(o.markers.rebuild), error: compile(o.markers.error), panic: compile(o.markers.panic) };
    if (o.logFile) mkdirSync(dirname(o.logFile), { recursive: true });
  }

  private emit(e: ProcessEvent): void {
    try { this.o.onEvent?.(e); } catch { /* a broken listener must not stop the run */ }
  }

  private setState(state: ProcessState, reason: string): void {
    if (this.state === state) return;
    this.state = state;
    const at = this.now();
    this.timeline.push({ state, reason, at });
    this.emit({ kind: "state", state, reason, at });
  }

  private finding(kind: ProcessFinding["kind"], text: string): void {
    const key = `${kind}|${text.slice(0, 120)}`;
    if (this.seenFindings.has(key) || this.findings.length >= MAX_FINDINGS) return;
    this.seenFindings.add(key);
    this.findings.push({ seq: this.seq, kind, text: text.slice(0, 300) });
  }

  start(argv: string[], cwd: string, extraEnv: Record<string, string> = {}, baseEnv: NodeJS.ProcessEnv = process.env): void {
    const bad = (this.o.validate ?? validateCommand)(argv);
    if (bad) throw new Error(bad);
    if (this.child) throw new Error("The app is already running.");
    this.stopping = false;
    this.exit = null;
    this.readyHint = false;
    this.setState("starting", `Started ${argv.join(" ")}`);
    const child = (this.o.spawnFn ?? defaultSpawn)(argv[0]!, argv.slice(1), { cwd, env: childEnv(baseEnv, extraEnv) });
    this.child = child;
    this.exited = new Promise<void>((done) => {
      let ended = false;
      const end = (code: number | null, signal: string | null): void => {
        if (ended) return;
        ended = true;
        for (const s of ["stdout", "stderr"] as const) this.flush(s);
        this.exit = { code, signal };
        this.emit({ kind: "exit", code, signal });
        if (!this.stopping) {
          this.finding("crash", `The process ended on its own (exit code ${code ?? "none"}${signal ? `, signal ${signal}` : ""}).`);
          this.setState("crashed", `Exited on its own with code ${code ?? "none"}`);
        } else this.setState("stopped", "Stopped by REO");
        this.child = null;
        done();
      };
      child.on("exit", end);
      child.on("error", (e) => {
        this.line("stderr", `Could not start: ${e.message}`);
        this.finding("error", `Could not start the command: ${e.message}`);
        end(null, null);
      });
    });
    child.stdout?.on("data", (b: Buffer | string) => this.chunk("stdout", String(b)));
    child.stderr?.on("data", (b: Buffer | string) => this.chunk("stderr", String(b)));
  }

  private chunk(stream: LineStream, text: string): void {
    const parts = (this.carry[stream] + text).split(/\r\n|\n|\r/);
    this.carry[stream] = parts.pop() ?? "";
    for (const p of parts) this.line(stream, p);
    // A very long unfinished line is cut so it cannot grow without limit.
    if (this.carry[stream].length > MAX_LINE_CHARS * 4) { this.line(stream, this.carry[stream]); this.carry[stream] = ""; }
  }
  private flush(stream: LineStream): void {
    if (this.carry[stream]) { this.line(stream, this.carry[stream]); this.carry[stream] = ""; }
  }

  private line(stream: LineStream, raw: string): void {
    const plain = raw.replace(ANSI, "").trimEnd().slice(0, MAX_LINE_CHARS);
    if (!plain.trim()) return;
    const m = maskOutgoing(plain);
    const text = m.ok ? m.text : WITHHELD_LINE;
    const seq = ++this.seq;
    this.lines.push({ seq, stream, text });
    if (this.lines.length > (this.o.maxLines ?? MAX_KEPT_LINES)) this.lines.shift();
    if (this.o.logFile && this.logBytes < MAX_LOG_BYTES) {
      const row = `[${stream}] ${text}\n`;
      this.logBytes += row.length;
      try { appendFileSync(this.o.logFile, row, "utf8"); } catch { /* the log is a copy; the run goes on */ }
    }
    this.emit({ kind: "line", seq, stream, text });
    this.classify(text);
  }

  private classify(text: string): void {
    const hit = (k: keyof LabMarkers): boolean => this.rx[k].some((r) => r.test(text));
    if (hit("panic")) { this.finding("panic", text); this.setState("error", "A panic or crash message appeared"); return; }
    if (hit("error")) { this.finding("error", text); if (this.state !== "ready") this.setState("error", "An error message appeared"); return; }
    if (hit("ready")) this.readyHint = true;
    if (hit("rebuild") && (this.state === "ready" || this.state === "rebuilding")) { this.setState("rebuilding", text.slice(0, 120)); return; }
    if (hit("building")) {
      if (this.state === "ready") this.setState("rebuilding", text.slice(0, 120));
      else if (this.state === "starting" || this.state === "error") this.setState("building", text.slice(0, 120));
    }
  }

  /** The caller proved the app answers (its QA MCP replied). */
  markReady(reason: string): void {
    if (this.state !== "stopped" && this.state !== "crashed") this.setState("ready", reason);
  }

  get running(): boolean { return this.child !== null; }
  get pid(): number | undefined { return this.child?.pid; }

  async stop(waitMs = STOP_WAIT_MS): Promise<{ ended: boolean }> {
    const child = this.child;
    if (!child) return { ended: true };
    this.stopping = true;
    await (this.o.killTree ?? defaultKillTree)(child).catch(() => {});
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ended = await Promise.race([this.exited.then(() => true), new Promise<boolean>((r) => { timer = setTimeout(() => r(false), waitMs); })]);
    clearTimeout(timer);
    return { ended };
  }

  async waitExit(): Promise<void> { await this.exited; }
}

/** Polls `probe` until it says yes, the process dies, the run is stopped or time runs out. */
export async function waitUntilReady(
  sup: ProcessSupervisor,
  probe: () => Promise<boolean>,
  o: { timeoutMs: number; intervalMs: number; sleep: (ms: number) => Promise<void>; signal?: AbortSignal | undefined },
): Promise<{ ok: true } | { ok: false; reason: string }> {
  let waited = 0;
  for (;;) {
    if (o.signal?.aborted) return { ok: false, reason: "The run was stopped." };
    if (sup.state === "crashed") return { ok: false, reason: `The app ended before it was ready: ${sup.findings.find((f) => f.kind === "crash")?.text ?? "it crashed"}` };
    if (sup.state === "stopped") return { ok: false, reason: "The app was stopped." };
    if (await probe().catch(() => false)) { sup.markReady("The app's QA MCP answered"); return { ok: true }; }
    if (waited >= o.timeoutMs) {
      const err = sup.findings.find((f) => f.kind === "error" || f.kind === "panic");
      return { ok: false, reason: `The app was not ready after ${Math.round(o.timeoutMs / 1000)} s${err ? `. First error in its output: ${err.text}` : sup.readyHint ? ". Its output said it was listening, but the QA MCP did not answer." : ""}` };
    }
    await o.sleep(o.intervalMs);
    waited += o.intervalMs;
  }
}
