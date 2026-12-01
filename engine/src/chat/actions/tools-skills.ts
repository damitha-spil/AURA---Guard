// Chat tools, group "skills": the playbooks REO follows. Look at them, or make and change them.
// New and changed skills are written in REO's LOCAL skills folder (data/generated-skills). The shipped skills in
// plugin/aura-guard/skills change only when the caller says scope "plugin", and the confirmation then says so loudly.
// Nothing is deleted: archive moves the folder into _archive/.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { stringify as stringifyYaml } from "yaml";
import { generatedSkillsDir } from "../../agents/creations.ts";
import { maskOutgoing } from "../../mask/mask.ts";
import { saveRestorePoint } from "../../safety/restore-points.ts";
import { getSkill, listSkills } from "../../roles/skills.ts";
import { clip } from "./chat-card.ts";
import { ToolRefusal, argRequired, argText } from "./tool-types.ts";
import type { ToolCtx, ToolDef, ToolPreview, ToolResult } from "./tool-types.ts";

const SAFE_SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const MAX_SKILL_BODY_CHARS = 8_000;
export const MAX_SKILL_DESC_CHARS = 300;
const MAX_VIEW_CHARS = 6_000;
const MAX_DIFF_CHARS = 6_000;
const MAX_DIFF_LINES = 400;

/** A small line diff (unified style, no context lines beyond the changes). Capped. */
export function unifiedDiff(before: string, after: string): string {
  const a = before ? before.split("\n") : [];
  const b = after ? after.split("\n") : [];
  if (a.length > MAX_DIFF_LINES || b.length > MAX_DIFF_LINES) return `(too long to show line by line: ${a.length} lines become ${b.length})`;
  const dp: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const out: string[] = [];
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { i++; j++; }
    else if (j < b.length && (i === a.length || dp[i]![j + 1]! > dp[i + 1]![j]!)) out.push(`+ ${b[j++]}`);
    else out.push(`- ${a[i++]}`);
  }
  const text = out.join("\n");
  return text.length > MAX_DIFF_CHARS ? `${text.slice(0, MAX_DIFF_CHARS)}\n... (cut short)` : text || "(no change)";
}

const skillsListTool: ToolDef = {
  id: "skills_list", group: "skills", title: "List skills",
  description: "Lists the skills REO can follow: the shipped ones and the ones made on this computer.",
  more: "Shows name, one-line description and category. Skills made by REO or by you are marked as such.",
  inputs: [{ name: "category", type: "text", required: false, about: "security, qa, qe or core." }], risk: "read", confirm: false,
  run: async (args, ctx): Promise<ToolResult> => {
    const cat = argText(args, "category", 20);
    const all = listSkills(ctx.cfg.root, (["security", "qa", "qe", "core"] as const).find((c) => c === cat), generatedSkillsDir(ctx.cfg.dataDir));
    const text = all.length ? all.map((s) => `- ${s.name} (${s.category}${s.createdBy === "reo" ? ", made on this computer" : ""}): ${s.description}`).join("\n") : "No skills found.";
    return { ok: true, text, card: { kind: "skills", title: "Skills", status: "done", summary: `${all.length} skill${all.length === 1 ? "" : "s"}`, rows: all.slice(0, 40).map((s) => ({ text: s.name, detail: clip(s.description, 140) })) } };
  },
};

const skillView: ToolDef = {
  id: "skill_view", group: "skills", title: "Read a skill",
  description: "Shows the text of one skill.",
  more: "The text is masked and cut to 6,000 characters.",
  inputs: [{ name: "name", type: "text", required: true, about: "The skill's name." }], risk: "read", confirm: false,
  run: async (args, ctx): Promise<ToolResult> => {
    const name = argRequired(args, "name", 80).trim().toLowerCase();
    const doc = getSkill(ctx.cfg.root, name, generatedSkillsDir(ctx.cfg.dataDir));
    if (!doc) return { ok: false, text: `There is no skill called "${name}".` };
    const m = maskOutgoing(doc.body);
    if (!m.ok) return { ok: false, text: "That skill looks like it holds a secret, so it is not shown." };
    const text = m.text.slice(0, MAX_VIEW_CHARS);
    return { ok: true, text: `${doc.name}: ${doc.description}\n\n${text}`, card: { kind: "skills", title: doc.name, status: "info", summary: doc.description } };
  },
};

type Scope = "local" | "plugin";
interface Plan { action: "create" | "update" | "archive"; name: string; scope: Scope; base: string; folder: string; file: string; before: string; after: string }

function plan(args: Record<string, unknown>, ctx: ToolCtx): Plan {
  const action = argText(args, "action", 20);
  if (action !== "create" && action !== "update" && action !== "archive") throw new ToolRefusal("action must be create, update or archive.");
  const name = argRequired(args, "name", 80).trim().toLowerCase();
  if (!SAFE_SKILL_NAME.test(name)) throw new ToolRefusal(`"${name}" is not a good skill name. Use lower case letters, digits and dashes, up to 64 characters.`);
  const scope: Scope = argText(args, "scope", 10) === "plugin" ? "plugin" : "local";
  const base = resolve(scope === "plugin" ? join(ctx.cfg.root, "plugin", "aura-guard", "skills") : generatedSkillsDir(ctx.cfg.dataDir));
  const folder = resolve(join(base, name));
  if (!folder.startsWith(base + sep)) throw new ToolRefusal("That skill folder is not allowed.");
  const file = join(folder, "SKILL.md");
  const before = existsSync(file) ? readFileSync(file, "utf8") : "";
  const otherBase = resolve(scope === "plugin" ? generatedSkillsDir(ctx.cfg.dataDir) : join(ctx.cfg.root, "plugin", "aura-guard", "skills"));
  if (action === "create") {
    if (before || existsSync(join(otherBase, name, "SKILL.md"))) throw new ToolRefusal(`A skill called "${name}" already exists. Use update to change it.`);
  } else if (!before) {
    throw new ToolRefusal(`There is no ${scope === "plugin" ? "shipped" : "local"} skill called "${name}" to ${action}.`);
  }
  if (action === "archive") return { action, name, scope, base, folder, file, before, after: "" };
  const descIn = argText(args, "description", 1000).trim();
  const bodyIn = argText(args, "body", MAX_SKILL_BODY_CHARS + 1).trim();
  if (bodyIn.length > MAX_SKILL_BODY_CHARS) throw new ToolRefusal(`Keep a skill within ${MAX_SKILL_BODY_CHARS} characters.`);
  if (action === "create" && (!descIn || !bodyIn)) throw new ToolRefusal("A new skill needs a description and a body.");
  const existing = before ? getSkill(ctx.cfg.root, name, scope === "local" ? generatedSkillsDir(ctx.cfg.dataDir) : undefined) : null;
  const description = descIn || existing?.description || "";
  const body = bodyIn || existing?.body || "";
  const md = maskOutgoing(description), mb = maskOutgoing(body);
  if (!md.ok || !mb.ok) throw new ToolRefusal("That skill text looks like it holds a secret, so nothing was written.");
  const fm = stringifyYaml({ name, description: md.text.slice(0, MAX_SKILL_DESC_CHARS), ...(scope === "local" ? { created_by: "reo", origin: "chat" } : {}) }).trimEnd();
  return { action, name, scope, base, folder, file, before, after: `---\n${fm}\n---\n\n${mb.text}\n` };
}

const skillManage: ToolDef = {
  id: "skill_manage", group: "skills", title: "Make or change a skill",
  description: "Creates, changes or archives a skill. It shows the change and asks first.",
  more: "Skills are written in REO's local skills folder. Shipped skills (plugin/aura-guard/skills) change only with scope \"plugin\", and the confirmation says so. Archive moves the skill into an _archive folder; nothing is deleted. Text with a secret is refused; a body is limited to 8,000 characters.",
  inputs: [
    { name: "action", type: "text", required: true, about: "create, update or archive." },
    { name: "name", type: "text", required: true, about: "Lower case letters, digits, dashes." },
    { name: "description", type: "text", required: false, about: "One line." },
    { name: "body", type: "text", required: false, about: "The skill's text." },
    { name: "scope", type: "text", required: false, about: "local (default) or plugin." },
  ],
  risk: "changes-data", confirm: true,
  prepare: (args, ctx): ToolPreview => {
    const p = plan(args, ctx);
    const loud = p.scope === "plugin" ? "THIS CHANGES A SHIPPED SKILL in the REO plugin folder, which is part of the code. " : "";
    return {
      what: `${loud}${p.action === "create" ? "Create" : p.action === "update" ? "Change" : "Archive"} the skill "${p.name}"`,
      where: p.scope === "plugin" ? "plugin/aura-guard/skills (shipped with REO)" : "REO's local skills folder",
      sends: { action: p.action, name: p.name, scope: p.scope },
      diff: p.action === "archive" ? `The skill folder is moved into ${p.scope === "plugin" ? "plugin/aura-guard/skills" : "the local skills folder"}/_archive/. Nothing is deleted.` : unifiedDiff(p.before, p.after),
    };
  },
  run: async (args, ctx): Promise<ToolResult> => {
    if (!ctx.confirmed) throw new ToolRefusal("This changes a skill, so it needs your confirmation first.");
    const p = plan(args, ctx);
    if (p.action === "archive") {
      const stamp = (ctx.deps.now ?? (() => new Date()))().toISOString().replace(/[:.]/g, "-");
      const dest = join(p.base, "_archive", `${p.name}-${stamp}`);
      mkdirSync(join(p.base, "_archive"), { recursive: true });
      renameSync(p.folder, dest);
      return { ok: true, text: `Archived the skill "${p.name}". Nothing was deleted.`, card: { kind: "skills", title: "Skill archived", status: "done", summary: `${p.name} was moved to _archive.` } };
    }
    mkdirSync(p.folder, { recursive: true });
    if (p.before) saveRestorePoint({ dataDir: ctx.cfg.dataDir, vaultDir: ctx.cfg.dataDir }, "skills", p.file, "Before a skill was changed in chat");
    writeFileSync(p.file, p.after, "utf8");
    return { ok: true, text: `${p.action === "create" ? "Created" : "Changed"} the skill "${p.name}".`, card: { kind: "skills", title: p.action === "create" ? "Skill created" : "Skill changed", status: "done", summary: p.name } };
  },
};

export const SKILL_TOOLS: ToolDef[] = [skillsListTool, skillView, skillManage];
