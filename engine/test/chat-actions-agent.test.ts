// Agent mode and the workspace tools: the model may only ASK for a tool (use_tool). Reads run at once; a call that changes
// data shows an approval card with the exact action and runs only after Approve; a switched-off tool is refused with a
// plain sentence; a command a model wrote is never run without the card.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { maskAll } from "../src/brain/client.ts";
import type { CompleteFn, CompleteRequest } from "../src/brain/client.ts";
import { runAgent } from "../src/chat/agent-loop.ts";
import type { AgentDeps } from "../src/chat/agent-loop.ts";
import { ApprovalHub } from "../src/chat/approvals.ts";
import type { ApprovalCard } from "../src/chat/approvals.ts";
import { prepareToolCall, runToolCall } from "../src/chat/actions/tool-host.ts";
import { DEFAULT_TOOL_SETTINGS } from "../src/chat/actions/tool-settings.ts";
import type { ToolSettings } from "../src/chat/actions/tool-settings.ts";
import { makeToolCtx } from "../src/chat/actions/workspace.ts";
import { seed, tmpCfg } from "./chat-helpers.ts";

const usage = { input_tokens: 1, output_tokens: 1 };
const input = { system: ["rules"], user: "Question: write a note", sources: [], backend: "Test plan" };

function script(replies: string[], seen: CompleteRequest[] = []): CompleteFn {
  let i = 0;
  return async (req) => { maskAll([...req.system, req.user]); seen.push(req); return { text: replies[Math.min(i++, replies.length - 1)]!, usage }; };
}

function rig(settings: Partial<ToolSettings> = {}, spawned: string[] = []) {
  const cfg = tmpCfg();
  const repo = mkdtempSync(join(tmpdir(), "reo-agent-repo-"));
  writeFileSync(join(repo, "a.txt"), "hello");
  cfg.repos = [{ id: "app", path: repo }];
  const s = { ...DEFAULT_TOOL_SETTINGS, ...settings };
  const hub = new ApprovalHub(2000);
  const cards: ApprovalCard[] = [];
  const mk = (confirmed: boolean) => makeToolCtx(cfg, { settings: s, confirmed, deps: { git: { branch: async () => "feature", dirty: async () => false }, command: { shellProgram: () => { spawned.push("started"); return null; } } } });
  const d = (complete: CompleteFn, decide: "approve" | "decline" | null): AgentDeps => ({
    cfg, db: seed(), webOn: false, complete,
    actions: {
      approve: (r) => {
        const p = hub.request({ ...r, chatId: null, onCard: (c) => { cards.push(c); if (decide) setImmediate(() => void hub.decide(c.id, decide === "approve")); } });
        return p;
      },
      attachments: () => [], openLink: async () => {},
    },
    hostTool: {
      prepare: async (tool, args) => {
        const p = await prepareToolCall(tool, { ...args, fromModel: true }, mk(false));
        if (!p.ok) return p;
        return { ok: true as const, needsConfirm: p.needsConfirm, title: p.tool.title, detail: `${p.preview?.what ?? ""}\n${p.preview?.diff ?? ""}`, changes: p.tool.risk === "changes-data" };
      },
      run: (tool, args, confirmed) => runToolCall(tool, { ...args, fromModel: true }, mk(confirmed)),
    },
  });
  return { cfg, d, cards, scratch: join(cfg.dataDir, "scratch") };
}

test("a model that asks to write a file gets an approval card with the change; nothing is written until Approve", async () => {
  const r = rig();
  const ask = '{"tool":"use_tool","args":{"tool":"write_file","args":{"path":"scratch/note.txt","content":"first line\\n"}}}';
  const out = await runAgent(input, r.d(script([ask, "Done."]), "approve"));
  assert.match(out.text, /^Done\./);
  assert.match(out.text, /1 action you approved was done/, "the closing line does not say nothing was changed");
  assert.equal(r.cards.length, 1);
  assert.equal(r.cards[0]!.kind, "tool_action");
  assert.match(r.cards[0]!.detail, /first line/, "the card shows what would change");
  assert.equal(readFileSync(join(r.scratch, "note.txt"), "utf8"), "first line\n");

  const r2 = rig();
  await runAgent(input, r2.d(script([ask, "Not done."]), "decline"));
  assert.equal(existsSync(join(r2.scratch, "note.txt")), false, "declined means nothing was written");
});

test("a write into a registered repo is refused outright, with no card", async () => {
  const r = rig();
  const seen: CompleteRequest[] = [];
  const ask = '{"tool":"use_tool","args":{"tool":"write_file","args":{"path":"app/a.txt","content":"x"}}}';
  await runAgent(input, r.d(script([ask, "Refused."], seen), "approve"));
  assert.equal(r.cards.length, 0);
  assert.match(seen.at(-1)!.user, /read only/i);
});

test("reads run at once; a gated tool is refused until the owner turns it on; a model-written command always needs its card", async () => {
  const spawned: string[] = [];
  const r = rig({}, spawned);
  const seen: CompleteRequest[] = [];
  const read = '{"tool":"use_tool","args":{"tool":"read_document","args":{"path":"app/a.txt"}}}';
  await runAgent(input, r.d(script([read, "ok"], seen), null));
  assert.equal(r.cards.length, 0);
  assert.match(seen.at(-1)!.user, /hello/);

  const web = '{"tool":"use_tool","args":{"tool":"web_fetch","args":{"url":"https://example.com/"}}}';
  const seenWeb: CompleteRequest[] = [];
  await runAgent(input, r.d(script([web, "ok"], seenWeb), null));
  assert.match(seenWeb.at(-1)!.user, /off/i);

  const sh = '{"tool":"use_tool","args":{"tool":"run_shell","args":{"command":"git status","repo":"app"}}}';
  const seenSh: CompleteRequest[] = [];
  await runAgent(input, r.d(script([sh, "ok"], seenSh), null));
  assert.match(seenSh.at(-1)!.user, /Terminal is off/);
  assert.deepEqual(spawned, []);

  const on = rig({ shell: true, autoReadOnlyCommands: true }, spawned);
  await runAgent(input, on.d(script([sh, "ok"]), "decline"));
  assert.equal(on.cards.length, 1, "even with the read-only setting, a model-written command shows its card");
  assert.match(on.cards[0]!.detail, /PowerShell command/);
  assert.deepEqual(spawned, [], "declined: nothing started");
});

test("a role pass never gets use_tool", async () => {
  const { rolePassTools } = await import("../src/chat/agent-loop.ts");
  const parent = new Set(["use_tool", "read_file", "find_text"] as const);
  assert.ok(!rolePassTools(parent as never, "qa").has("use_tool" as never));
  void mkdirSync;
});
