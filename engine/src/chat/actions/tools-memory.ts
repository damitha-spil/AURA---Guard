// Chat tools, group "memory": what REO remembers about the owner and the repos, and what it knows from past chats.
// Reuses REO's own stores: chat/memory.ts (short owner facts), the vault (notes: new ones stay "proposed"), the index
// (search), the chat store (past messages) and the QA memory. Aura's company data is not here.

import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { dbPath } from "../../config.ts";
import { openDb } from "../../index/db.ts";
import type { Db } from "../../index/db.ts";
import { search } from "../../index/search.ts";
import { recallMemory } from "../../memory/qa-memory.ts";
import { ToolError, redactSecrets } from "../../tools/native/common.ts";
import { loadVault } from "../../vault/load.ts";
import { CreationLog, runCreateTool } from "../follow-through.ts";
import { addMemory, listMemory, memoryBlock, removeMemory } from "../memory.ts";
import { ChatStore } from "../store.ts";
import { clip } from "./chat-card.ts";
import type { ChatCard } from "./chat-card.ts";
import { ToolRefusal, argRequired, argText } from "./tool-types.ts";
import type { ToolCtx, ToolDef, ToolDeps, ToolResult } from "./tool-types.ts";

/** Tests may hand in an open index; production opens the project index if there is one. */
export type MemoryToolDeps = ToolDeps & { openIndex?: () => { db: Db; release: () => void } | null };

const MAX_SEARCH_RESULTS = 8;
const MAX_PROJECT_NOTES = 20;

function needConfirmed(ctx: ToolCtx): void {
  if (!ctx.confirmed) throw new ToolRefusal("This changes REO's data, so it needs your confirmation first.");
}

function openIndex(ctx: ToolCtx): { db: Db; release: () => void } | null {
  const custom = (ctx.deps as MemoryToolDeps).openIndex;
  if (custom) return custom();
  const file = dbPath(ctx.cfg);
  if (!existsSync(file)) return null;
  const db = openDb(file);
  return { db, release: () => db.close() };
}

const rowsCard = (title: string, rows: { text: string; detail?: string }[], summary?: string): ChatCard => ({
  kind: "memory", title, status: "done", ...(summary ? { summary } : {}), rows: rows.slice(0, 40).map((r) => ({ text: clip(r.text, 160), ...(r.detail ? { detail: clip(r.detail) } : {}) })),
});

const memoryFiles = (dataDir: string): { name: string; path: string }[] => [
  { name: "memory.json", path: join(dataDir, "memory", "memory.json") },
  { name: "qa-memory.json", path: join(dataDir, "qa-memory.json") },
];

const memory: ToolDef = {
  id: "memory", group: "memory", title: "Always-in-context notes",
  description: "Shows what REO keeps in mind in every chat: your saved facts and the titles of the project notes you approved.",
  more: "Your facts come from Settings > Memory (short, up to 40, never a secret or a private value). Project notes are the active notes in the vault; proposed ones are left out until you approve them. Nothing here is a source for facts about the code: those need a cited source.",
  inputs: [], risk: "read", confirm: false,
  run: async (_a, ctx): Promise<ToolResult> => {
    const mine = listMemory(ctx.cfg.dataDir);
    const notes = loadVault(ctx.cfg.vaultDir).notes.filter((n) => n.meta.status === "active").slice(0, MAX_PROJECT_NOTES);
    const block = memoryBlock(ctx.cfg.dataDir);
    const text = [
      mine.length ? `Your facts (${mine.length}):\n${block}` : "No personal facts are saved yet.",
      notes.length ? `Approved project notes (${notes.length}):\n${notes.map((n) => `- ${n.meta.title ?? n.meta.id} (${n.meta.type})`).join("\n")}` : "No approved project notes.",
    ].join("\n\n");
    return { ok: true, text, card: rowsCard("What REO keeps in mind", [...mine.map((m) => ({ text: m.text, detail: "your fact" })), ...notes.map((n) => ({ text: n.meta.title ?? n.meta.id, detail: `note, ${n.meta.type}` }))]) };
  },
};

const memorySave: ToolDef = {
  id: "memory_save", group: "memory", title: "Remember a fact",
  description: "Saves one short fact about how you like to work, in REO's own memory.",
  more: "Same rules as \"remember ...\": up to 300 characters, refused when it holds a secret or a private value (a name, an address), and a near-duplicate is flagged instead of saved. It changes only REO's own memory file, so it does not ask first; you can edit or delete it in Settings > Memory.",
  inputs: [{ name: "text", type: "text", required: true, about: "The fact, in general words." }, { name: "allow_similar", type: "boolean", required: false, about: "Save even when a close one exists." }],
  risk: "changes-data", confirm: false,
  run: async (args, ctx): Promise<ToolResult> => {
    const r = addMemory(ctx.cfg.dataDir, argRequired(args, "text", 600), (ctx.deps.now ?? (() => new Date()))(), { allowSimilar: args["allow_similar"] === true });
    return r.ok
      ? { ok: true, text: `Remembered: ${r.entry.text}\nYou can edit or delete it in Settings > Memory.`, card: { kind: "memory", title: "Remembered", status: "done", summary: r.entry.text } }
      : { ok: false, text: r.error };
  },
};

const memorySearch: ToolDef = {
  id: "memory_search", group: "memory", title: "Search memory and past chats",
  description: "Finds your saved facts, QA memory notes and earlier chat messages that mention some words.",
  more: "Looks at your facts, the QA memory (verified findings first) and the stored, already masked text of past chats. Returns at most 8 of each, as short snippets.",
  inputs: [{ name: "query", type: "text", required: true, about: "Words to look for." }], risk: "read", confirm: false,
  run: async (args, ctx): Promise<ToolResult> => {
    const q = argRequired(args, "query", 300).trim();
    const words = q.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 2);
    const facts = listMemory(ctx.cfg.dataDir).filter((m) => words.some((w) => m.text.toLowerCase().includes(w))).slice(0, MAX_SEARCH_RESULTS);
    const chats = new ChatStore(ctx.cfg.dataDir).search(q).slice(0, MAX_SEARCH_RESULTS);
    const qa = recallMemory(ctx.cfg.dataDir, q, MAX_SEARCH_RESULTS);
    const rows = [
      ...facts.map((m) => ({ text: m.text, detail: "your fact" })),
      ...qa.map((m) => ({ text: m.title, detail: `QA memory (${m.confidence}): ${redactSecrets(m.content).slice(0, 160)}` })),
      ...chats.map((c) => ({ text: c.title, detail: `chat: ${c.snippet}` })),
    ];
    const text = rows.length ? rows.map((r) => `- ${r.text}${r.detail ? ` (${r.detail})` : ""}`).join("\n") : "Nothing found.";
    return { ok: true, text, card: rowsCard(`Memory search: ${clip(q, 60)}`, rows, rows.length ? `${rows.length} match${rows.length === 1 ? "" : "es"}` : "Nothing found.") };
  },
};

const knowledgeSearch: ToolDef = {
  id: "knowledge_search", group: "memory", title: "Search REO's knowledge",
  description: "Searches REO's own knowledge about the repos and QA: vault notes, docs and commits in the project index.",
  more: "Uses the project index (the same search the chat uses). Only internal developer knowledge is searched. When no index has been built yet it says so instead of guessing.",
  inputs: [{ name: "query", type: "text", required: true, about: "Words to look for." }], risk: "read", confirm: false,
  run: async (args, ctx): Promise<ToolResult> => {
    const q = argRequired(args, "query", 300);
    const h = openIndex(ctx);
    if (!h) return { ok: true, text: "REO has not indexed the project yet, so there is nothing to search. Build the index first (npm run guard -- index)." };
    try {
      const hits = search(h.db, q, { audience: "internal_dev", limit: 6 });
      const text = hits.length ? hits.map((x) => `[${x.ref}] (${x.kind}) ${x.title}\n  ${x.snippet}`).join("\n") : "No matches.";
      return { ok: true, text, card: rowsCard(`Knowledge: ${clip(q, 60)}`, hits.map((x) => ({ text: x.title, detail: `${x.kind} ${x.ref}` })), hits.length ? undefined : "No matches.") };
    } finally {
      h.release();
    }
  },
};

const knowledgeUpdate: ToolDef = {
  id: "knowledge_update", group: "memory", title: "Propose a knowledge note",
  description: "Proposes a new vault note about the repos or QA. It stays unapproved until you accept it in the Inbox.",
  more: "Only a proposal: the note is written with status proposed, through the same path as a chat's propose_note. Allowed types: pattern, domain, choice, incident. A text that looks like a secret is refused. REO never edits or approves an existing note here.",
  inputs: [
    { name: "type", type: "text", required: true, about: "pattern, domain, choice or incident." },
    { name: "title", type: "text", required: true, about: "Short title." },
    { name: "body", type: "text", required: true, about: "Plain text." },
  ],
  risk: "changes-data", confirm: true,
  prepare: (args) => ({ what: "Propose a vault note (unapproved until you accept it in the Inbox)", where: "REO's vault", sends: { type: argText(args, "type", 20), title: argText(args, "title", 100), body: argText(args, "body", 4000) } }),
  run: async (args, ctx): Promise<ToolResult> => {
    needConfirmed(ctx);
    const log = new CreationLog();
    try {
      const text = runCreateTool("propose_note", args, { cfg: ctx.cfg, chatId: ctx.chatId, log });
      return { ok: true, text, card: { kind: "memory", title: "Note proposed", status: "done", summary: text, links: [{ label: "Open the Inbox", view: "activity" }] } };
    } catch (e) {
      if (e instanceof ToolError) return { ok: false, text: e.message };
      throw e;
    }
  },
};

const knowledgeForget: ToolDef = {
  id: "knowledge_forget", group: "memory", title: "Forget a saved fact",
  description: "Removes one of your saved facts from REO's memory by its id.",
  more: "Removes a fact from Settings > Memory (a restore point is kept). It never deletes or changes vault notes; to retire a note, change its status in the Inbox.",
  inputs: [{ name: "id", type: "text", required: true, about: "The fact's id (from memory_search or Settings > Memory)." }],
  risk: "changes-data", confirm: true,
  prepare: (args, ctx) => {
    const id = argRequired(args, "id", 40);
    const e = listMemory(ctx.cfg.dataDir).find((m) => m.id === id);
    if (!e) throw new ToolRefusal("There is no saved fact with that id.");
    return { what: "Forget this saved fact", where: "REO's memory (Settings > Memory)", sends: { id, text: e.text } };
  },
  run: async (args, ctx): Promise<ToolResult> => {
    needConfirmed(ctx);
    const id = argRequired(args, "id", 40);
    return removeMemory(ctx.cfg.dataDir, id)
      ? { ok: true, text: "Forgotten. Vault notes were not touched.", card: { kind: "memory", title: "Forgotten", status: "done", summary: "The fact is removed from REO's memory." } }
      : { ok: false, text: "There is no saved fact with that id." };
  },
};

const memoryBackup: ToolDef = {
  id: "memory_backup", group: "memory", title: "Back up memory",
  description: "Copies REO's memory files into a dated backup folder. Owner only.",
  more: "Copies memory/memory.json and qa-memory.json from REO's data folder to backups/memory-<time>/ in the same data folder. Nothing leaves this computer. Refused when there is nothing to copy.",
  inputs: [], risk: "changes-data", confirm: true,
  prepare: (_a, ctx) => {
    const found = memoryFiles(ctx.cfg.dataDir).filter((f) => existsSync(f.path));
    if (!found.length) throw new ToolRefusal("There is no memory to back up yet.");
    return { what: "Copy REO's memory files to a backup folder", where: "REO's data folder (backups/)", sends: { files: found.map((f) => f.name) } };
  },
  run: async (_a, ctx): Promise<ToolResult> => {
    needConfirmed(ctx);
    const found = memoryFiles(ctx.cfg.dataDir).filter((f) => existsSync(f.path));
    if (!found.length) throw new ToolRefusal("There is no memory to back up yet.");
    const stamp = (ctx.deps.now ?? (() => new Date()))().toISOString().replace(/[:.]/g, "-");
    const dir = join(ctx.cfg.dataDir, "backups", `memory-${stamp}`);
    mkdirSync(dir, { recursive: true });
    for (const f of found) copyFileSync(f.path, join(dir, f.name));
    const rel = `backups/memory-${stamp}`;
    return { ok: true, text: `Copied ${found.length} memory file${found.length === 1 ? "" : "s"} to ${rel}.`, card: { kind: "memory", title: "Memory backed up", status: "done", summary: `${found.length} file${found.length === 1 ? "" : "s"} copied to ${rel}.`, facts: [{ label: "Saved in", value: rel }] } };
  },
};

export const MEMORY_TOOLS: ToolDef[] = [memory, memorySave, memorySearch, knowledgeSearch, knowledgeUpdate, knowledgeForget, memoryBackup];
