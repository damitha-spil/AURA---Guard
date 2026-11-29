// Plain words to a schedule, by fixed rules (no model). The task must be one of the entries below, and each
// of those must also pass the unattended read-only list in cli/commands-daily.ts: that list stays the authority.

import { unattendedRefusal } from "../cli/commands-daily.ts";

/** What may be scheduled. `names` are the words a person may type after "run". */
export const SCHEDULE_TASKS: readonly { key: string; label: string; argv: string[]; names: string[] }[] = [
  { key: "health", label: "Health check", argv: ["health"], names: ["health", "health check", "qa health", "qa health check", "system health"] },
  { key: "index", label: "Rebuild the index", argv: ["index"], names: ["index", "the index", "rebuild the index"] },
  { key: "check", label: "Check the vault notes", argv: ["check"], names: ["check", "vault check", "note check"] },
  { key: "stale", label: "Find stale notes", argv: ["stale"], names: ["stale", "stale check", "stale notes"] },
  { key: "logcheck", label: "Check the AI logs", argv: ["logcheck"], names: ["logcheck", "log check", "ai log check"] },
  { key: "prs-sync", label: "Sync pull request data", argv: ["prs", "sync"], names: ["prs sync", "pr sync", "pull request sync", "sync pull requests"] },
  { key: "qa-backend", label: "QA backend checks", argv: ["qa", "backend"], names: ["qa backend", "backend qa"] },
  { key: "qa-status", label: "QA status", argv: ["qa", "status"], names: ["qa status"] },
  { key: "rules-propose", label: "Propose rules (saved as proposed)", argv: ["rules", "propose"], names: ["rules propose", "propose rules"] },
];

/** The shortest repeat allowed, so a typing slip cannot keep this computer busy. */
export const MIN_INTERVAL_MINUTES = 15;

export type When =
  /** Local time. `days`: 0 is Sunday. */
  | { kind: "daily"; days: number[]; hour: number; minute: number }
  | { kind: "interval"; minutes: number };

export type ParsedSchedule = { ok: true; when: When; task: string; summary: string } | { ok: false; error: string };

const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const HELP = 'Try "every weekday at 6pm run health", "every monday and friday at 09:30 run stale notes" or "every 2 hours run qa status".';
const pad = (n: number): string => String(n).padStart(2, "0");

export function taskByKey(key: string): (typeof SCHEDULE_TASKS)[number] | null {
  const t = SCHEDULE_TASKS.find((x) => x.key === key);
  return t && unattendedRefusal(t.argv, false) === null ? t : null;
}

function parseTime(s: string): { hour: number; minute: number } | string {
  if (s === "noon") return { hour: 12, minute: 0 };
  if (s === "midnight") return { hour: 0, minute: 0 };
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/.exec(s);
  if (!m) return `I could not read the time "${s}". Write it like 6pm or 18:00.`;
  let hour = Number(m[1]);
  const minute = Number(m[2] ?? 0);
  if (minute > 59) return "The minutes must be 00 to 59.";
  if (m[3]) {
    if (hour < 1 || hour > 12) return "With am or pm, the hour must be 1 to 12.";
    hour = (hour % 12) + (m[3] === "pm" ? 12 : 0);
  } else if (m[2] === undefined) return `Is "${s}" morning or evening? Add am or pm, or write it like 18:00.`;
  else if (hour > 23) return "The hour must be 0 to 23.";
  return { hour, minute };
}

function parseDays(s: string): number[] | null {
  if (s === "day") return [0, 1, 2, 3, 4, 5, 6];
  if (s === "weekday" || s === "weekdays") return [1, 2, 3, 4, 5];
  if (s === "weekend") return [0, 6];
  const out = s.split(/\s*(?:,|\band\b)\s*/).filter(Boolean).map((w) => DAYS.indexOf(w.replace(/s$/, "")));
  return out.length && out.every((d) => d >= 0) ? [...new Set(out)].sort() : null;
}

export function parseSchedule(phrase: string): ParsedSchedule {
  const text = phrase.toLowerCase().replace(/\s+/g, " ").trim().replace(/[.!]$/, "");
  if (!text) return { ok: false, error: HELP };
  const m = /^(?:every|each) (.+?) run (.+)$/.exec(text.replace(/^daily\b/, "every day"));
  if (!m) return { ok: false, error: `I could not read that. ${HELP}` };
  const [, rule, words] = m as unknown as [string, string, string];
  const task = SCHEDULE_TASKS.find((t) => t.names.includes(words.trim()));
  if (!task || !taskByKey(task.key)) return { ok: false, error: `Only these read-only jobs can be scheduled: ${SCHEDULE_TASKS.map((t) => t.names[0]).join(", ")}.` };

  const every = /^(?:(\d{1,4}) )?(minute|minutes|hour|hours)$/.exec(rule);
  if (every) {
    const minutes = Number(every[1] ?? 1) * (every[2]!.startsWith("hour") ? 60 : 1);
    if (minutes < MIN_INTERVAL_MINUTES || minutes > 24 * 60) return { ok: false, error: `Repeat between every ${MIN_INTERVAL_MINUTES} minutes and every 24 hours.` };
    return { ok: true, when: { kind: "interval", minutes }, task: task.key, summary: `${task.label}, every ${minutes % 60 === 0 ? `${minutes / 60} hour(s)` : `${minutes} minutes`}` };
  }
  const at = /^(.+?) at (.+)$/.exec(rule);
  const days = at ? parseDays(at[1]!) : null;
  if (!at || !days) return { ok: false, error: `I could not read when to run it. ${HELP}` };
  const time = parseTime(at[2]!.trim());
  if (typeof time === "string") return { ok: false, error: time };
  const dayText = days.length === 7 ? "every day" : days.join() === "1,2,3,4,5" ? "every weekday (Monday to Friday)" : `every ${days.map((d) => DAYS[d]![0]!.toUpperCase() + DAYS[d]!.slice(1)).join(", ")}`;
  return { ok: true, when: { kind: "daily", days, ...time }, task: task.key, summary: `${task.label}, ${dayText} at ${pad(time.hour)}:${pad(time.minute)} (this computer's time)` };
}

/** The first run strictly after `from`. A run that was missed is not made up later. */
export function nextRun(when: When, from: Date): Date {
  if (when.kind === "interval") return new Date(from.getTime() + when.minutes * 60_000);
  for (let add = 0; add <= 7; add++) {
    const d = new Date(from.getFullYear(), from.getMonth(), from.getDate() + add, when.hour, when.minute);
    if (d.getTime() > from.getTime() && when.days.includes(d.getDay())) return d;
  }
  throw new Error("A schedule needs at least one day.");
}
