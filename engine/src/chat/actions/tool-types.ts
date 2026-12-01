// Chat tools: the same groups Aura has (files, documents, web, terminal, memory, skills, visual, clarify),
// written in REO's engine. A tool is REO code. A model may only ASK for one (a strict JSON request, or the chat
// planner maps a message to it); REO checks the request, shows the exact action, and runs it itself.
// See docs/adr/004-chat-actions.md. One group = one file `tools-<group>.ts` exporting a ToolDef[].

import type { CompleteFn } from "../../brain/client.ts";
import type { NativeDeps } from "../../tools/native/chat.ts";
import type { GuardConfig } from "../../types.ts";
import type { ChatCard } from "./chat-card.ts";
import type { CommandDeps } from "./command-run.ts";
import type { ToolSettings } from "./tool-settings.ts";

export type ToolRisk = "read" | "changes-data";
export type ToolGroup = "files" | "documents" | "web" | "terminal" | "memory" | "skills" | "visual" | "clarify";

export const TOOL_GROUPS: { id: ToolGroup; title: string; about: string }[] = [
  { id: "files", title: "Files", about: "Look at files in your repos and REO's scratch folder, and write in the scratch folder." },
  { id: "documents", title: "Documents", about: "Make CSV, Excel, Word, PDF and PowerPoint files from facts you give. Saved in REO's reports folder." },
  { id: "web", title: "Web", about: "Search the web and read pages. Off until you turn on network use." },
  { id: "terminal", title: "Terminal", about: "Write and run commands. Off until you turn it on, and each one asks first." },
  { id: "memory", title: "Memory and knowledge", about: "What REO remembers about you and your repos, and what it knows from past chats." },
  { id: "skills", title: "Skills", about: "The playbooks REO follows. Look at them, or make and change them." },
  { id: "visual", title: "Charts and diagrams", about: "Draw a chart or a diagram in the chat." },
  { id: "clarify", title: "Questions", about: "Ask you one short question with choices when it cannot go on." },
];

export interface ToolInput { name: string; type: "text" | "number" | "boolean" | "list" | "object"; required: boolean; about: string }

/** What test code replaces: the network, the browser, the shell, the clock, the model. Production leaves it empty. */
export interface ToolDeps {
  native?: NativeDeps;
  command?: CommandDeps;
  complete?: CompleteFn;
  now?: () => Date;
  env?: NodeJS.ProcessEnv;
  /** Reads the repo state a command rule needs (branch name, uncommitted work). Tests replace it. */
  git?: { branch: (cwd: string) => Promise<string | null>; dirty: (cwd: string) => Promise<boolean | null> };
  /** The project index, for knowledge_search. */
  openIndex?: () => { db: import("../../index/db.ts").Db; release: () => void } | null;
}

export interface ToolCtx {
  cfg: GuardConfig;
  chatId: string | null;
  settings: ToolSettings;
  /** <dataDir>/scratch: the only folder REO writes in besides reports. Scripts and notes of REO's own live here. */
  scratchDir: string;
  /** <dataDir>/reports/files: where made documents are saved. */
  reportsDir: string;
  /** Always true: REO never writes in a registered repo (AGENTS.md). Kept as data so a test can see the guardrail. */
  readOnlyRepos: boolean;
  signal?: AbortSignal | undefined;
  deps: ToolDeps;
  /** The person confirmed this exact call (a confirm token or an approval card). run() of a changing tool needs it. */
  confirmed: boolean;
  /** The words of the person's message: a folder path outside REO's folders is used only when they typed it. */
  userText?: string | undefined;
  /** Progress while a tool runs (a command's output lines). */
  onProgress?: ((card: ChatCard) => void) | undefined;
}

export interface ToolPreview {
  what: string;
  where: string;
  /** What leaves REO or changes, shown in the confirmation (masked before it is shown). */
  sends: unknown;
  /** A unified diff of a file change, capped. */
  diff?: string;
  /** The owner's own setting says this exact call may run without asking (read-only commands). Only the tool sets it. */
  skipConfirm?: boolean;
}

export interface ToolResult {
  ok: boolean;
  /** Plain text for the model, or for the chat reply when no card is shown. Untrusted when it holds file or web content. */
  text: string;
  card?: ChatCard;
}

/** Thrown when a call is refused outright: not confirmable ("read-only repo", "outside the workspace", "blocked command"). */
export class ToolRefusal extends Error {
  constructor(message: string) { super(message); this.name = "ToolRefusal"; }
}

export interface ToolDef {
  id: string;
  group: ToolGroup;
  title: string;
  /** One plain sentence for the Tools page. */
  description: string;
  /** The longer text behind "More": limits, what is refused, where results go. */
  more: string;
  inputs: ToolInput[];
  risk: ToolRisk;
  /** Off until the owner turns this setting on. */
  gate?: "network" | "shell";
  /** Needs the person's confirmation before run(). */
  confirm: boolean;
  /** Checks the arguments and describes exactly what would happen. Throws ToolRefusal for a call that must not run at all. */
  prepare?: (args: Record<string, unknown>, ctx: ToolCtx) => Promise<ToolPreview> | ToolPreview;
  run: (args: Record<string, unknown>, ctx: ToolCtx) => Promise<ToolResult>;
}

// ---------- small helpers every group uses ----------

export const argText = (args: Record<string, unknown>, key: string, max = 4000): string => {
  const v = args[key];
  return typeof v === "string" ? v.slice(0, max) : "";
};
export const argRequired = (args: Record<string, unknown>, key: string, max = 4000): string => {
  const v = argText(args, key, max);
  if (!v.trim()) throw new ToolRefusal(`"${key}" is needed.`);
  return v;
};
export const argBool = (args: Record<string, unknown>, key: string): boolean => args[key] === true;
export const argList = (args: Record<string, unknown>, key: string, max = 200): unknown[] => (Array.isArray(args[key]) ? (args[key] as unknown[]).slice(0, max) : []);
