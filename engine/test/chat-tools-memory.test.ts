// Chat tools, group "memory": REO's own memory, search, proposed notes only, forget never touches the vault, backup.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { ChatStore } from "../src/chat/store.ts";
import { MEMORY_TOOLS } from "../src/chat/actions/tools-memory.ts";
import type { MemoryToolDeps } from "../src/chat/actions/tools-memory.ts";
import { ToolRefusal } from "../src/chat/actions/tool-types.ts";
import type { ToolDef } from "../src/chat/actions/tool-types.ts";
import { makeToolCtx } from "../src/chat/actions/workspace.ts";
import { listMemory } from "../src/chat/memory.ts";
import { loadVault } from "../src/vault/load.ts";
import { fakeSecret, seed, tmpCfg } from "./chat-helpers.ts";

const tool = (id: string): ToolDef => MEMORY_TOOLS.find((t) => t.id === id)!;

test("risk, confirmation and ids of the memory group", () => {
  const got = Object.fromEntries(MEMORY_TOOLS.map((t) => [t.id, `${t.risk}/${t.confirm}`]));
  assert.deepEqual(got, {
    memory: "read/false", memory_save: "changes-data/false", memory_search: "read/false", knowledge_search: "read/false",
    knowledge_update: "changes-data/true", knowledge_forget: "changes-data/true", memory_backup: "changes-data/true",
  });
});

test("memory_save reuses the memory rules: a secret and a private value are refused, a near-duplicate is flagged", async () => {
  const cfg = tmpCfg();
  const ctx = makeToolCtx(cfg);
  const bad = await tool("memory_save").run({ text: `my token is ${fakeSecret()}` }, ctx);
  assert.equal(bad.ok, false);
  assert.match(bad.text, /secret/);
  assert.equal(listMemory(cfg.dataDir).length, 0);
  const ok = await tool("memory_save").run({ text: "Prefer short answers with the result first" }, ctx);
  assert.equal(ok.ok, true);
  const near = await tool("memory_save").run({ text: "Prefer short answers with the result first please" }, ctx);
  assert.equal(near.ok, false);
  assert.match(near.text, /already remembers/);
  assert.equal(listMemory(cfg.dataDir).length, 1);
  const shown = await tool("memory").run({}, ctx);
  assert.match(shown.text, /Prefer short answers/);
});

test("memory_search looks in facts, past chats and QA memory; knowledge_search says plainly when nothing is indexed", async () => {
  const cfg = tmpCfg();
  const ctx = makeToolCtx(cfg);
  await tool("memory_save").run({ text: "Always run the quick scenario set before a release" }, ctx);
  const store = new ChatStore(cfg.dataDir);
  const chat = store.create();
  store.append(chat.id, { role: "user", text: "How do we handle the scenario pass rates?" });
  const r = await tool("memory_search").run({ query: "scenario" }, ctx);
  assert.match(r.text, /quick scenario set/);
  assert.match(r.text, /chat:/);
  const none = await tool("knowledge_search").run({ query: "guard" }, ctx);
  assert.match(none.text, /not indexed/);
  const db = seed();
  const withIndex = makeToolCtx(cfg, { deps: { openIndex: () => ({ db, release: () => {} }) } as MemoryToolDeps });
  const hit = await tool("knowledge_search").run({ query: "ERP create" }, withIndex);
  assert.match(hit.text, /rule-erp-create/);
});

test("knowledge_update only PROPOSES a note, and only after confirmation", async () => {
  const cfg = tmpCfg();
  const args = { type: "pattern", title: "Run quick scenarios first", body: "Run the quick set before the full set." };
  const prep = await tool("knowledge_update").prepare!(args, makeToolCtx(cfg));
  assert.match(prep.what, /unapproved/);
  await assert.rejects(() => tool("knowledge_update").run(args, makeToolCtx(cfg)), ToolRefusal);
  const r = await tool("knowledge_update").run(args, makeToolCtx(cfg, { confirmed: true }));
  assert.equal(r.ok, true);
  const notes = loadVault(cfg.vaultDir).notes;
  assert.equal(notes.length, 1);
  assert.equal(notes[0]!.meta.status, "proposed");
  const bad = await tool("knowledge_update").run({ ...args, type: "rule" }, makeToolCtx(cfg, { confirmed: true }));
  assert.equal(bad.ok, false, "only the proposable note types");
  const leak = await tool("knowledge_update").run({ ...args, body: `key ${fakeSecret()}` }, makeToolCtx(cfg, { confirmed: true }));
  assert.equal(leak.ok, false);
});

test("knowledge_forget removes one saved fact and never touches vault notes", async () => {
  const cfg = tmpCfg();
  await tool("knowledge_update").run({ type: "domain", title: "A domain note", body: "Plain words about the domain." }, makeToolCtx(cfg, { confirmed: true }));
  const before = loadVault(cfg.vaultDir).notes.length;
  await tool("memory_save").run({ text: "Likes the summary in three bullet points" }, makeToolCtx(cfg));
  const id = listMemory(cfg.dataDir)[0]!.id;
  const prep = await tool("knowledge_forget").prepare!({ id }, makeToolCtx(cfg));
  assert.match(JSON.stringify(prep.sends), /three bullet points/);
  await assert.rejects(() => tool("knowledge_forget").run({ id }, makeToolCtx(cfg)), ToolRefusal);
  await assert.rejects(async () => tool("knowledge_forget").prepare!({ id: "ffffffffffffffff" }, makeToolCtx(cfg)), ToolRefusal);
  const r = await tool("knowledge_forget").run({ id }, makeToolCtx(cfg, { confirmed: true }));
  assert.equal(r.ok, true);
  assert.equal(listMemory(cfg.dataDir).length, 0);
  assert.equal(loadVault(cfg.vaultDir).notes.length, before, "the vault is untouched");
  const noteId = loadVault(cfg.vaultDir).notes[0]!.meta.id;
  await assert.rejects(async () => tool("knowledge_forget").prepare!({ id: noteId }, makeToolCtx(cfg)), ToolRefusal, "a note id is not a fact id");
});

test("memory_backup refuses when empty, then copies the memory files after confirmation", async () => {
  const cfg = tmpCfg();
  await assert.rejects(async () => tool("memory_backup").prepare!({}, makeToolCtx(cfg)), ToolRefusal);
  await tool("memory_save").run({ text: "Keep release notes short" }, makeToolCtx(cfg));
  const prep = await tool("memory_backup").prepare!({}, makeToolCtx(cfg));
  assert.match(JSON.stringify(prep.sends), /memory\.json/);
  await assert.rejects(() => tool("memory_backup").run({}, makeToolCtx(cfg)), ToolRefusal);
  const now = (): Date => new Date("2026-12-01T10:00:00.000Z");
  const r = await tool("memory_backup").run({}, makeToolCtx(cfg, { confirmed: true, deps: { now } }));
  assert.equal(r.ok, true);
  const dir = join(cfg.dataDir, "backups");
  const made = readdirSync(dir);
  assert.equal(made.length, 1);
  assert.ok(existsSync(join(dir, made[0]!, "memory.json")));
});
