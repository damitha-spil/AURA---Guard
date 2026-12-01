// Chat tools, group "clarify": ask the person ONE short question with 2 to 5 choices when REO cannot go on.
// The choices become buttons; a click is sent as an ordinary chat message (never as a command).

import { clip } from "./chat-card.ts";
import { ToolRefusal, argList, argText } from "./tool-types.ts";
import type { ToolDef, ToolResult } from "./tool-types.ts";

export const MAX_QUESTION_CHARS = 240;
export const MAX_OPTION_CHARS = 80;

export interface NeedsInput { question: string; options: { id: string; label: string; value: string }[] }

/** The same shape and ids (o0..o4) as the agent loop's ask_user. Null when the question or choices are not usable. */
export function clarifyNeedsInput(args: Record<string, unknown>): NeedsInput | null {
  const question = argText(args, "question", MAX_QUESTION_CHARS).replace(/\s+/g, " ").trim();
  const options = argList(args, "options", 20)
    .map((o) => (typeof o === "string" ? o.replace(/\s+/g, " ").trim().slice(0, MAX_OPTION_CHARS) : ""))
    .filter(Boolean)
    .slice(0, 5);
  if (!question || options.length < 2) return null;
  return { question, options: options.map((o, i) => ({ id: `o${i}`, label: o, value: o })) };
}

const clarify: ToolDef = {
  id: "clarify", group: "clarify", title: "Ask one question",
  description: "Asks you one short question with 2 to 5 choices when the request could mean different things.",
  more: "Used only when the answer changes the work. Your click is sent as a normal chat message, so it can never start a command by itself.",
  inputs: [
    { name: "question", type: "text", required: true, about: "One short question." },
    { name: "options", type: "list", required: true, about: "2 to 5 choices." },
  ],
  risk: "read", confirm: false,
  run: async (args): Promise<ToolResult> => {
    const n = clarifyNeedsInput(args);
    if (!n) throw new ToolRefusal("Give one question and 2 to 5 choices.");
    return {
      ok: true, text: n.question,
      card: { kind: "clarify", title: clip(n.question, 120), status: "info", rows: n.options.map((o) => ({ text: o.label })) },
    };
  },
};

export const CLARIFY_TOOLS: ToolDef[] = [clarify];
