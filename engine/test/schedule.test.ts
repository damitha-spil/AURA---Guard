// Plain-words schedules. No real job is started: the runner is a fake.
// (Written, not run: the owner has not cleared a test run for this change.)
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nextRun, parseSchedule, SCHEDULE_TASKS, taskByKey } from "../src/schedule/parse.ts";
import { Scheduler } from "../src/schedule/scheduler.ts";

test("parse: plain words become a schedule; unclear or unlisted jobs are refused", () => {
  const p = parseSchedule("Every weekday at 6pm run QA health");
  assert.ok(p.ok && p.task === "health" && p.when.kind === "daily" && p.when.hour === 18);
  assert.ok(parseSchedule("every 2 hours run qa status").ok);
  for (const bad of ["every day at 6 run health", "every day at 6pm run diary", "every 1 minutes run health", "run health"]) assert.equal(parseSchedule(bad).ok, false, bad);
  for (const t of SCHEDULE_TASKS) assert.ok(taskByKey(t.key), `${t.key} is on the unattended list`);
});

test("next run skips the weekend", () => {
  const fri = new Date(2026, 10, 27, 19, 0);
  assert.equal(nextRun({ kind: "daily", days: [1, 2, 3, 4, 5], hour: 18, minute: 0 }, fri).getDay(), 1);
});

test("scheduler: due jobs run once, never overlap, keep capped output and show failure", async () => {
  let at = new Date(2026, 10, 29, 10, 0);
  let calls = 0;
  let release = (): void => {};
  const s = new Scheduler({
    dataDir: mkdtempSync(join(tmpdir(), "sched-")), cwd: ".", now: () => at,
    run: () => { calls++; return new Promise((res) => { release = () => res({ code: 2, output: "x".repeat(5000), timedOut: false }); }); },
  });
  assert.ok(s.add("every 15 minutes run health", { outputCap: 500 }).ok);
  at = new Date(at.getTime() + 16 * 60_000);
  const first = s.tick();
  at = new Date(at.getTime() + 16 * 60_000);
  await s.tick();
  assert.equal(calls, 1);
  release();
  await first;
  const last = s.list()[0]!.last!;
  assert.equal(last.status, "failed");
  assert.ok(last.output.length < 600);
});
