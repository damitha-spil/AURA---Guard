// The tool host: every chat tool in one list, the checks that apply to all of them, and the catalogue the Tools page shows.
// A group file only describes its tools; the switches (network, terminal), the confirmation and the refusal handling
// are here, so no group can forget them. See docs/adr/004-chat-actions.md.

import { FILE_TOOLS } from "./tools-files.ts";
import { DOCUMENT_TOOLS } from "./tools-documents.ts";
import { WEB_TOOLS } from "./tools-web.ts";
import { TERMINAL_TOOLS } from "./tools-terminal.ts";
import { MEMORY_TOOLS } from "./tools-memory.ts";
import { SKILL_TOOLS } from "./tools-skills.ts";
import { VISUAL_TOOLS } from "./tools-visual.ts";
import { CLARIFY_TOOLS } from "./tools-clarify.ts";
import type { ToolSettings } from "./tool-settings.ts";
import { TOOL_GROUPS, ToolRefusal } from "./tool-types.ts";
import type { ToolCtx, ToolDef, ToolGroup, ToolPreview, ToolResult } from "./tool-types.ts";

export const ALL_TOOLS: readonly ToolDef[] = [...FILE_TOOLS, ...DOCUMENT_TOOLS, ...WEB_TOOLS, ...TERMINAL_TOOLS, ...MEMORY_TOOLS, ...SKILL_TOOLS, ...VISUAL_TOOLS, ...CLARIFY_TOOLS];
export const getTool = (id: string): ToolDef | undefined => ALL_TOOLS.find((t) => t.id === id);

const GATE_NOTE: Record<NonNullable<ToolDef["gate"]>, string> = {
  network: "Network use is off. Turn it on in the Tools page.",
  shell: "Terminal is off. Turn it on in the Tools page.",
};

export function toolState(t: ToolDef, s: ToolSettings): { state: "on" | "off"; stateNote?: string } {
  if (t.gate && !s[t.gate]) return { state: "off", stateNote: GATE_NOTE[t.gate] };
  return { state: "on" };
}

export interface ToolCatalogueTool {
  id: string; title: string; description: string; more: string; risk: ToolDef["risk"]; group: ToolGroup; gate?: ToolDef["gate"]; confirm: boolean;
  state: "on" | "off"; stateNote?: string; inputs: ToolDef["inputs"];
}
export interface ToolCatalogueGroup { id: ToolGroup; title: string; about: string; tools: ToolCatalogueTool[] }

export function toolCatalogue(settings: ToolSettings): ToolCatalogueGroup[] {
  return TOOL_GROUPS.map((g) => ({
    ...g,
    tools: ALL_TOOLS.filter((t) => t.group === g.id).map((t) => ({
      id: t.id, title: t.title, description: t.description, more: t.more, risk: t.risk, group: t.group, ...(t.gate ? { gate: t.gate } : {}), confirm: t.confirm,
      ...toolState(t, settings), inputs: t.inputs,
    })),
  }));
}

export type Prepared =
  | { ok: false; refused: string }
  | { ok: true; tool: ToolDef; preview: ToolPreview | null; needsConfirm: boolean };

/** Checks a call without doing it: the switch, the arguments, the workspace and the rules. Never changes anything. */
export async function prepareToolCall(id: string, args: Record<string, unknown>, ctx: ToolCtx): Promise<Prepared> {
  const tool = getTool(id);
  if (!tool) return { ok: false, refused: "That tool does not exist." };
  if (tool.gate && !ctx.settings[tool.gate]) return { ok: false, refused: GATE_NOTE[tool.gate] };
  try {
    const preview = tool.prepare ? await tool.prepare(args, ctx) : null;
    return { ok: true, tool, preview, needsConfirm: tool.confirm && preview?.skipConfirm !== true };
  } catch (e) {
    if (e instanceof ToolRefusal) return { ok: false, refused: e.message };
    throw e;
  }
}

/** Runs a call. A tool that needs confirmation does not run unless `ctx.confirmed` is true. A refusal comes back as text, never as a crash. */
export async function runToolCall(id: string, args: Record<string, unknown>, ctx: ToolCtx): Promise<ToolResult> {
  const p = await prepareToolCall(id, args, ctx);
  if (!p.ok) return { ok: false, text: p.refused };
  if (p.needsConfirm && !ctx.confirmed) return { ok: false, text: "This needs the person's confirmation first, so it was not done." };
  try {
    return await p.tool.run(args, ctx);
  } catch (e) {
    if (e instanceof ToolRefusal) return { ok: false, text: e.message };
    return { ok: false, text: `It did not work: ${((e as Error).message ?? "unknown error").split("\n")[0]}` };
  }
}
