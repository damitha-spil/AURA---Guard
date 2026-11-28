// Plan limits from each CLI's own `/usage` command. The CLI answers it itself: no model turn, no tokens,
// and REO reads no credential file and calls no private endpoint.

import { findAgy, findClaude, runProgram } from "../brain/backends.ts";
import type { Launcher } from "../brain/backends.ts";
import type { StoredWindow } from "./limits.ts";

/** A usage read should take seconds. Longer means the CLI is stuck or waiting for a sign-in. */
export const CLI_LIMITS_TIMEOUT_MS = 30_000;

export type CliLimitsId = "claude-cli" | "antigravity-cli";
export type CliLimitsResult = { windows: StoredWindow[] } | { problem: string; unsupported?: boolean };

const FIVE_HOURS = 5 * 3600;
const WEEK = 7 * 86_400;
const percent = (x: number): number => Math.round(Math.min(100, Math.max(0, x)) * 10) / 10;

/** `agy -p /usage --output-format json`. Null when the output is not the usage command's answer. */
export function windowsFromAgyUsage(stdout: string): StoredWindow[] | null {
  let v: any;
  try { v = JSON.parse(stdout.trim()); } catch { return null; }
  if (v?.command?.name !== "usage" || !Array.isArray(v.command.data?.groups)) return null;
  const out: StoredWindow[] = [];
  for (const group of v.command.data.groups) {
    const name = String(group?.name ?? "").replace(/\s*models$/i, "").replace(" and ", " & ").slice(0, 40);
    const buckets: any[] = Array.isArray(group?.buckets) ? group.buckets : [];
    // The short window comes first on screen.
    for (const b of [...buckets].sort((a, c) => Number(c?.window === "5h") - Number(a?.window === "5h"))) {
      const kind = b?.window === "5h" ? "5-hour" : b?.window === "weekly" ? "Weekly" : null;
      if (!name || !kind || typeof b.remaining_fraction !== "number") continue;
      const reset = Date.parse(b.reset_time);
      out.push({
        label: `${name} · ${kind}`, percentLeft: percent(b.remaining_fraction * 100),
        resetsAt: Number.isFinite(reset) && reset > 0 ? new Date(reset).toISOString() : null, windowSeconds: kind === "5-hour" ? FIVE_HOURS : WEEK,
      });
    }
  }
  return out;
}

/** The wall-clock time in `zone` at an instant, written as if it were UTC. */
function wallClock(instant: number, zone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" }).formatToParts(instant);
  const n = (type: string): number => Number(parts.find((p) => p.type === type)?.value);
  return Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"));
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** "Nov 29, 6:50am (Asia/Colombo)" or "6am (UTC)" as an ISO time; null when the wording is something else. */
export function parseClaudeReset(text: string, now: Date): string | null {
  const m = /^(?:([A-Za-z]{3})[a-z]* (\d{1,2})(?:,| at)? )?(\d{1,2})(?::(\d{2}))? ?([ap]m) \(([^)]+)\)/i.exec(text.trim());
  if (!m) return null;
  const [, monthName, day, hour, minute = "0", half, zone] = m as unknown as string[];
  try {
    const today = new Date(wallClock(now.getTime(), zone!));
    const month = monthName ? MONTHS.indexOf(monthName.toLowerCase()) : today.getUTCMonth();
    if (month < 0) return null;
    const h = (Number(hour) % 12) + (half!.toLowerCase() === "pm" ? 12 : 0);
    let wall = Date.UTC(today.getUTCFullYear(), month, day ? Number(day) : today.getUTCDate(), h, Number(minute));
    const behind = today.getTime() - wall;
    // A reset is ahead of us: without a date it may be tomorrow; with one it may be next year.
    if (!monthName && behind > 0) wall += 86_400_000;
    else if (monthName && behind > 180 * 86_400_000) wall = new Date(wall).setUTCFullYear(today.getUTCFullYear() + 1);
    const guess = wall - (wallClock(wall, zone!) - wall);
    return new Date(wall - (wallClock(guess, zone!) - guess)).toISOString();
  } catch {
    return null; // unknown time zone name
  }
}

/** The "Current …: N% used · resets …" lines of Claude Code's /usage text. */
export function windowsFromClaudeUsage(text: string, now: Date): StoredWindow[] {
  const out: StoredWindow[] = [];
  for (const m of text.matchAll(/^Current (session|week)(?: \(([^)]+)\))?: (\d+(?:\.\d+)?)% used(?: · resets (.+))?$/gim)) {
    const [, kind, scope, used, reset] = m;
    const session = kind!.toLowerCase() === "session";
    const model = scope?.replace(/\s*only$/i, "");
    const label = session ? "5-hour limit" : !model || /^all models$/i.test(model) ? "Weekly limit" : `Weekly ${model} limit`;
    out.push({ label, percentLeft: percent(100 - Number(used)), resetsAt: reset ? parseClaudeReset(reset, now) : null, windowSeconds: session ? FIVE_HOURS : WEEK });
  }
  return out;
}

const CLI = {
  "claude-cli": {
    name: "Claude Code",
    find: findClaude,
    // No --disable-slash-commands here: /usage must stay a command. Tools, MCP and user settings stay off.
    args: ["-p", "/usage", "--output-format", "json", "--no-session-persistence", "--setting-sources", "", "--strict-mcp-config", "--permission-mode", "dontAsk", "--tools", ""],
  },
  "antigravity-cli": { name: "The Antigravity CLI", find: findAgy, args: ["-p", "/usage", "--output-format", "json"] },
};

export interface CliLimitsOptions {
  env: Record<string, string | undefined>;
  now: Date;
  /** Tests pass a fake program; null means "not installed". */
  launcher?: Launcher | null;
}

export async function readCliLimits(id: CliLimitsId, o: CliLimitsOptions): Promise<CliLimitsResult> {
  const cli = CLI[id];
  const launcher = o.launcher !== undefined ? o.launcher : cli.find({ env: o.env });
  if (!launcher) return { problem: `${cli.name} was not found on this PC.` };
  const env: Record<string, string | undefined> = { ...o.env };
  // With an API key set, Claude Code would report the key's billing instead of the plan.
  delete env["ANTHROPIC_API_KEY"];
  delete env["ANTHROPIC_AUTH_TOKEN"];
  try {
    const r = await runProgram({ launcher, args: cli.args, stdin: "", timeoutMs: CLI_LIMITS_TIMEOUT_MS, env });
    if (r.code !== 0) return { problem: `${cli.name} could not report limits. Check that it is signed in.` };
    const old = { problem: `This version of ${cli.name} did not answer /usage itself. Update it.`, unsupported: true };
    let windows: StoredWindow[] | null;
    if (id === "antigravity-cli") windows = windowsFromAgyUsage(r.stdout);
    else {
      const v = JSON.parse(r.stdout.trim()) as { num_turns?: unknown; result?: unknown };
      // A model turn means /usage went to the model as a question and cost tokens.
      windows = v.num_turns === 0 && typeof v.result === "string" ? windowsFromClaudeUsage(v.result, o.now) : null;
    }
    if (!windows) return old;
    return windows.length ? { windows } : { problem: `${cli.name} reported no plan limits. They exist only for a signed-in plan.` };
  } catch {
    return { problem: `${cli.name} did not answer in time or its answer could not be read.` };
  }
}
