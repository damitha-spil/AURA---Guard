// The routing table of chat actions: example messages and what REO decides to do. The two messages from the bug report
// ("can you QA something?" and "i havent told you to QA yet i just asked") must never start anything.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { classifyMessage } from "../src/chat/actions/kind.ts";
import type { ChatCard } from "../src/chat/actions/chat-card.ts";
import { planChat } from "../src/chat/actions/plan.ts";
import type { Plan } from "../src/chat/actions/plan.ts";
import { DEFAULT_TOOL_SETTINGS } from "../src/chat/actions/tool-settings.ts";
import type { ToolSettings } from "../src/chat/actions/tool-settings.ts";
import { makeToolCtx } from "../src/chat/actions/workspace.ts";
import { detectIntent } from "../src/chat/intent.ts";
import { tmpCfg } from "./chat-helpers.ts";

const USAGE = { input_tokens: 1, output_tokens: 1 };

function setup(settings: Partial<ToolSettings> = {}, opts: { repos?: number } = {}) {
  const cfg = tmpCfg();
  const n = opts.repos ?? 2;
  cfg.repos = [{ id: "demo", path: mkdtempSync(join(tmpdir(), "reo-plan-a-")) }, { id: "other", path: mkdtempSync(join(tmpdir(), "reo-plan-b-")) }].slice(0, n) as typeof cfg.repos;
  const s: ToolSettings = { ...DEFAULT_TOOL_SETTINGS, ...settings };
  const plan = (message: string, extra: { lastCard?: ChatCard | null; labRunning?: boolean; complete?: Parameters<typeof planChat>[0]["complete"] } = {}): Promise<Plan> =>
    planChat({
      message, history: [], cfg, settings: s, ...extra,
      toolCtx: (t) => makeToolCtx(cfg, { settings: s, userText: t, deps: { git: { branch: async () => "feature", dirty: async () => false } } }),
    });
  return { cfg, plan };
}

test("the two messages from the bug report never start work", async () => {
  const { plan } = setup();
  const q = await plan("can you QA something?");
  assert.equal(q.type, "answer");
  assert.match((q as { text: string }).text, /not start anything|until you tell me/i);
  assert.ok((q as { options?: unknown[] }).options?.length, "it asks which repo, with choices");
  const c = await plan("i havent told you to QA yet i just asked");
  assert.equal(c.type, "answer");
  assert.match((c as { text: string }).text, /nothing was started/i);
  // The old QA agent route also stays out of it.
  assert.equal(detectIntent("i havent told you to QA yet i just asked").intent, "ask");
});

test("message kinds", () => {
  const table: [string, string][] = [
    ["can you QA something?", "question"], ["what can you do?", "question"], ["how do I run the lab?", "question"], ["is the lab running", "question"],
    ["QA the Aura app", "instruction"], ["run the lab on D:\\apps\\demo", "instruction"], ["please show the open PRs", "instruction"], ["git status in demo", "instruction"],
    ["yes", "follow-up"], ["go ahead", "follow-up"], ["not now", "follow-up"], ["Yes, run it", "follow-up"],
    ["i havent told you to QA yet i just asked", "correction"], ["I didn't ask you to run anything", "correction"], ["why did you start that?", "correction"], ["don't run QA yet", "correction"],
    ["thanks, that was great", "other"],
  ];
  for (const [text, kind] of table) assert.equal(classifyMessage(text).kind, kind, text);
});

test("routing table: message to plan", async () => {
  const { plan } = setup();
  const table: [string, string, string?][] = [
    ["what can you do?", "answer"],
    ["how do I QA the app?", "answer"],
    ["can you run the lab on demo?", "answer"],
    ["don't run QA yet", "answer"],
    ["run the lab on demo", "propose", "lab.run"],
    ["run the lab", "answer"],
    ["QA the Aura app", "propose", "fullqa.run"],
    ["run the lab on C:\\apps\\some-app", "propose", "lab.run"],
    ["run the quick scenarios on demo", "propose", "scenarios.run"],
    ["learn the demo repo", "run", "lab.learn"],
    ["show me the open PRs", "run", "pr.list"],
    ["explain PR 12 in demo", "run", "pr.explain"],
    ["what changed in PR 7 in other", "run", "pr.diff"],
    ["can you show the open defects?", "run", "defects.list"],
    ["show the pass rates", "run", "scenarios.rates"],
    ["stop the lab", "run", "lab.stop"],
    ["show the last lab report", "run", "lab.report"],
    ["restore the app data", "propose", "lab.restore"],
    ["add a task: check the login screen", "run", "tasks.add"],
    ["are my tools ok", "run", "health.check"],
    ["install the missing tools", "run", "health.setup"],
    ["what should I test for the checkout feature", "pass"],
    ["thanks!", "pass"],
    ["yes", "pass"],
  ];
  for (const [text, type, id] of table) {
    const p = await plan(text);
    assert.equal(p.type, type, `${text} -> ${p.type}`);
    if (id) assert.equal((p as { actionId: string }).actionId, id, text);
  }
  const p = (await plan("run the lab on demo")) as Extract<Plan, { type: "propose" }>;
  assert.equal(p.inputs["repoId"], "demo");
  assert.equal(p.card.status, "proposed");
  assert.equal(p.card.proposal?.actionId, "lab.run");
  const win = (await plan("run the lab on C:\\apps\\some-app")) as Extract<Plan, { type: "propose" }>;
  assert.equal(win.inputs["repoPath"], "C:\\apps\\some-app");
});

test("with one repo, a missing repo is filled in and said; with none, it is asked", async () => {
  const one = setup({}, { repos: 1 });
  const p = (await one.plan("run the lab")) as Extract<Plan, { type: "propose" }>;
  assert.equal(p.type, "propose");
  assert.match(p.text, /picked demo/);
  const none = setup({}, { repos: 0 });
  const a = (await none.plan("run the lab")) as Extract<Plan, { type: "answer" }>;
  assert.equal(a.type, "answer");
  assert.match(a.text, /No repos are set up/);
});

test("yes and no only matter when a proposal waits", async () => {
  const { plan } = setup();
  const proposed = (await plan("run the lab on demo")) as Extract<Plan, { type: "propose" }>;
  const yes = await plan("yes", { lastCard: proposed.card });
  assert.deepEqual({ type: yes.type, id: (yes as { actionId: string }).actionId }, { type: "confirmed", id: "lab.run" });
  const no = await plan("no, not now", { lastCard: proposed.card });
  assert.equal(no.type, "answer");
  const done = await plan("yes", { lastCard: { ...proposed.card, status: "done" } });
  assert.equal(done.type, "pass", "a finished card is not waiting");
  const stop = await plan("stop", { labRunning: true });
  assert.equal((stop as { actionId?: string }).actionId, "lab.stop");
});

test("a correction while the lab runs offers to stop it, and starts nothing", async () => {
  const { plan } = setup();
  const p = (await plan("i didn't ask you to run that", { labRunning: true })) as Extract<Plan, { type: "answer" }>;
  assert.equal(p.type, "answer");
  assert.match(p.text, /stop the lab/);
});

test("run a command: off by default, shown first, blocked rules refuse, never auto from a model", async () => {
  const off = setup();
  const a = (await off.plan("run git status in demo")) as Extract<Plan, { type: "answer" }>;
  assert.equal(a.type, "answer");
  assert.match(a.text, /is off/i);

  const on = setup({ shell: true });
  const p = (await on.plan("run git status in demo")) as Extract<Plan, { type: "propose" }>;
  assert.equal(p.type, "propose");
  assert.equal(p.card.proposal?.command, "git status");
  assert.match(p.card.proposal?.where ?? "", /demo/);

  const blocked = (await on.plan("run git push --force origin feature in demo")) as Extract<Plan, { type: "answer" }>;
  assert.equal(blocked.type, "answer");
  assert.match(blocked.text, /will not do that/i);

  const auto = setup({ shell: true, autoReadOnlyCommands: true });
  const run = await auto.plan("run git status in demo");
  assert.equal(run.type, "run", "the owner's setting lets a read-only command run");
  const model = await auto.plan("make a command that lists the repo status for demo", {
    complete: async () => ({ text: '{"action":"tool.run","tool":"run_shell","inputs":{"command":"git status","repo":"demo"}}', usage: USAGE }),
  });
  assert.equal(model.type, "propose", "a command a model wrote is always shown first");
});

test("the model only picks an id from the catalogue; bad answers fall back to the normal answer", async () => {
  const { plan } = setup();
  const msg = "make me an overview of the quality report";
  const good = await plan(msg, { complete: async () => ({ text: 'Sure. {"action":"lab.report","inputs":{}}', usage: USAGE }) });
  assert.deepEqual({ t: good.type, id: (good as { actionId: string }).actionId }, { t: "run", id: "lab.report" });
  for (const text of ["not json", '{"action":"rm.everything"}', '{"action":null}', '{"action":"tool.run","tool":"nope"}']) {
    const p = await plan(msg, { complete: async () => ({ text, usage: USAGE }) });
    assert.equal(p.type, "pass", text);
  }
  let calls = 0;
  const count = async () => { calls++; return { text: "{}", usage: USAGE }; };
  await plan("can you QA something?", { complete: count });
  await plan("i havent told you to QA yet i just asked", { complete: count });
  assert.equal(calls, 0, "a question or a correction costs no model call");
});
