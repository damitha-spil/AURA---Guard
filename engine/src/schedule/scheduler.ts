// Schedules that run only while the REO engine is running. Nothing is installed in Windows. A run is one of
// the read-only commands of schedule/parse.ts as a child process; no model is called. data/schedules.json.

import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { maskOutgoing } from "../mask/mask.ts";
import { nextRun, parseSchedule, taskByKey } from "./parse.ts";
import type { When } from "./parse.ts";

export const MAX_SCHEDULES = 20;
/** How many scheduled runs may be going at once. One, because a job can use much of this computer's memory. */
export const MAX_CONCURRENT_SCHEDULE_RUNS = 1;
/** Per-schedule limits: the default, and the range the owner may choose. */
export const DEFAULT_TIME_LIMIT_MIN = 10;
export const MAX_TIME_LIMIT_MIN = 30;
export const DEFAULT_OUTPUT_CAP = 4_000;
export const MIN_OUTPUT_CAP = 500;
export const MAX_OUTPUT_CAP = 20_000;
/** What the child may print before it is stopped, so a noisy job cannot fill memory. */
const MAX_CHILD_BYTES = 1_000_000;
const TICK_MS = 30_000;

export type RunStatus = "ok" | "failed" | "timed-out";
export interface LastRun { at: string; status: RunStatus; note: string; output: string }
export interface Schedule {
  id: string;
  phrase: string;
  summary: string;
  task: string;
  when: When;
  paused: boolean;
  timeLimitMin: number;
  outputCap: number;
  created: string;
  nextRun: string;
  last?: LastRun;
}
export type ScheduleView = Schedule & { running: boolean };

export interface JobResult { code: number; output: string; timedOut: boolean }
export type RunJob = (argv: string[], cwd: string, timeoutMs: number) => Promise<JobResult>;

const MAIN = join(dirname(fileURLToPath(import.meta.url)), "..", "cli", "main.ts");

export const runJob: RunJob = (argv, cwd, timeoutMs) =>
  new Promise((resolve) => {
    const child = execFile(
      process.execPath,
      ["--experimental-strip-types", "--no-warnings", MAIN, ...argv],
      { cwd, timeout: timeoutMs, maxBuffer: MAX_CHILD_BYTES, windowsHide: true, encoding: "utf8" },
      (err, stdout, stderr) => {
        const code = err ? (typeof (err as { code?: unknown }).code === "number" ? (err as unknown as { code: number }).code : 1) : 0;
        resolve({ code, output: `${stdout}${stderr}`.trim(), timedOut: !!err && (err as { killed?: boolean }).killed === true });
      },
    );
    // No input is ever given, so a job that asks a question ends instead of waiting.
    child.stdin?.end();
  });

const clamp = (v: unknown, min: number, max: number, fallback: number): number =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : fallback;

export interface SchedulerDeps {
  dataDir: string;
  cwd: string;
  /** The engine's one-heavy-job lock: a scheduled run waits while something else holds it. */
  lock?: { tryAcquire: (name: string) => boolean; release: () => void };
  run?: RunJob;
  now?: () => Date;
}

export class Scheduler {
  private readonly running = new Set<string>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly d: SchedulerDeps;
  constructor(d: SchedulerDeps) {
    this.d = d;
  }

  private now(): Date {
    return this.d.now?.() ?? new Date();
  }

  private read(): Schedule[] {
    const f = join(this.d.dataDir, "schedules.json");
    if (!existsSync(f)) return [];
    try {
      const v: unknown = JSON.parse(readFileSync(f, "utf8"));
      return Array.isArray(v) ? (v as Schedule[]).filter((s) => s && typeof s.id === "string" && !!s.when) : [];
    } catch {
      return [];
    }
  }

  private write(all: Schedule[]): void {
    mkdirSync(this.d.dataDir, { recursive: true });
    const f = join(this.d.dataDir, "schedules.json");
    writeFileSync(`${f}.tmp`, JSON.stringify(all, null, 2));
    renameSync(`${f}.tmp`, f);
  }

  private change(id: string, fn: (s: Schedule) => void): Schedule | null {
    const all = this.read();
    const s = all.find((x) => x.id === id);
    if (!s) return null;
    fn(s);
    this.write(all);
    return s;
  }

  list(): ScheduleView[] {
    return this.read().map((s) => ({ ...s, running: this.running.has(s.id) }));
  }

  /** The phrase is read again here: what the screen showed is never trusted as the command. */
  add(phrase: string, limits: { timeLimitMin?: unknown; outputCap?: unknown } = {}): { ok: true; schedule: Schedule } | { ok: false; error: string } {
    const p = parseSchedule(phrase);
    if (!p.ok) return p;
    const all = this.read();
    if (all.length >= MAX_SCHEDULES) return { ok: false, error: `At most ${MAX_SCHEDULES} schedules. Delete one first.` };
    const now = this.now();
    const schedule: Schedule = {
      // The phrase matched the fixed grammar, so it holds only those words.
      id: randomBytes(8).toString("hex"), phrase: phrase.replace(/\s+/g, " ").trim().slice(0, 200), summary: p.summary, task: p.task, when: p.when, paused: false,
      timeLimitMin: clamp(limits.timeLimitMin, 1, MAX_TIME_LIMIT_MIN, DEFAULT_TIME_LIMIT_MIN),
      outputCap: clamp(limits.outputCap, MIN_OUTPUT_CAP, MAX_OUTPUT_CAP, DEFAULT_OUTPUT_CAP),
      created: now.toISOString(), nextRun: nextRun(p.when, now).toISOString(),
    };
    this.write([...all, schedule]);
    return { ok: true, schedule };
  }

  setPaused(id: string, paused: boolean): Schedule | null {
    return this.change(id, (s) => {
      s.paused = paused;
      if (!paused) s.nextRun = nextRun(s.when, this.now()).toISOString();
    });
  }

  remove(id: string): boolean {
    const all = this.read();
    const rest = all.filter((s) => s.id !== id);
    if (rest.length === all.length) return false;
    this.write(rest);
    return true;
  }

  /** Starts the clock. Times that passed while REO was closed are skipped, not made up. */
  start(): void {
    if (this.timer) return;
    const now = this.now();
    const all = this.read();
    let moved = false;
    for (const s of all) if (Date.parse(s.nextRun) <= now.getTime()) { s.nextRun = nextRun(s.when, now).toISOString(); moved = true; }
    if (moved) this.write(all);
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Runs what is due. A schedule never overlaps itself; one that has to wait stays due. */
  async tick(): Promise<void> {
    const now = this.now().getTime();
    const jobs: Promise<void>[] = [];
    for (const s of this.read()) {
      if (s.paused || Date.parse(s.nextRun) > now || this.running.has(s.id)) continue;
      if (this.running.size >= MAX_CONCURRENT_SCHEDULE_RUNS) break;
      if (this.d.lock && !this.d.lock.tryAcquire(`schedule:${s.task}`)) break;
      this.running.add(s.id);
      jobs.push(this.runOne(s).finally(() => {
        this.running.delete(s.id);
        this.d.lock?.release();
      }));
    }
    await Promise.all(jobs);
  }

  private async runOne(s: Schedule): Promise<void> {
    this.change(s.id, (x) => { x.nextRun = nextRun(x.when, this.now()).toISOString(); });
    // The command comes from the fixed table and the unattended list, never from the stored file.
    const task = taskByKey(s.task);
    let last: LastRun;
    if (!task) last = { at: this.now().toISOString(), status: "failed", note: "This job is not on the read-only list, so it was not run.", output: "" };
    else {
      const limit = clamp(s.timeLimitMin, 1, MAX_TIME_LIMIT_MIN, DEFAULT_TIME_LIMIT_MIN);
      const cap = clamp(s.outputCap, MIN_OUTPUT_CAP, MAX_OUTPUT_CAP, DEFAULT_OUTPUT_CAP);
      let r: JobResult;
      try {
        r = await (this.d.run ?? runJob)(task.argv, this.d.cwd, limit * 60_000);
      } catch (e) {
        r = { code: 1, output: e instanceof Error ? e.message : "The job could not start.", timedOut: false };
      }
      // Masked before it is kept. The end of the output is kept: that is where the result and errors are.
      const m = maskOutgoing(r.output);
      const output = !m.ok ? "[output withheld: it looked like a secret]" : m.text.length > cap ? `[earlier output cut]\n${m.text.slice(-cap)}` : m.text;
      last = {
        at: this.now().toISOString(),
        status: r.timedOut ? "timed-out" : r.code === 0 ? "ok" : "failed",
        note: r.timedOut ? `Stopped after the ${limit} minute limit.` : r.code === 0 ? "Finished." : `Failed with exit code ${r.code}.`,
        output,
      };
    }
    this.change(s.id, (x) => { x.last = last; });
  }
}
