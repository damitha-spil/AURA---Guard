// The capability catalogue: one place that says what REO can do from the chat. "What can you do?" is answered from
// here, and so is the planner (plan.ts). It is built from what is registered:
//   chat actions   the features REO runs from chat (ACTION_DEFS below; each names the HTTP route it is the same as, and a test
//                  checks that route still exists in the server code)
//   tools          every chat tool (tool-host.ts: files, documents, web, terminal, memory, skills, visual, clarify)
//   agents         the specialist agents (agents/registry.ts) and REO-made ones, reached with @name
//   skills         the playbooks in plugin/aura-guard/skills and REO's own (roles/skills.ts)
// Nothing here is a hard-coded paragraph about abilities.

import { listCustomAgents, generatedSkillsDir } from "../../agents/creations.ts";
import { PREBUILT_AGENTS } from "../../agents/registry.ts";
import { listSkills } from "../../roles/skills.ts";
import type { GuardConfig } from "../../types.ts";
import { loadToolSettings } from "./tool-settings.ts";
import type { ToolSettings } from "./tool-settings.ts";
import { ALL_TOOLS, toolState } from "./tool-host.ts";
import { TOOL_GROUPS } from "./tool-types.ts";

export type ActionRisk = "read" | "runs-app" | "changes-state";
export type ActionGroup = "test" | "pulls" | "work" | "health" | "files" | "agents";
export interface ActionInput { name: string; label: string; required: boolean; kind: "repo" | "text" | "number" | "choice"; choices?: string[] }

export interface ActionDef {
  id: string;
  group: ActionGroup;
  title: string;
  /** One plain sentence: what it does. */
  does: string;
  inputs: ActionInput[];
  risk: ActionRisk;
  /** The person must confirm (confirmGate) before it starts. */
  confirm: boolean;
  /** Messages that start it, for the "what can you do" answer and the model's routing prompt. */
  examples: string[];
  /** The app page with the full view. */
  view?: string;
  /** The HTTP route the feature already has (the same code), or "chat" when it exists only here. Drift-checked by a test. */
  route: string;
  /** Needs the owner's Terminal switch. */
  needsShell?: boolean;
}

const REPO: ActionInput = { name: "repo", label: "Which repo", required: true, kind: "repo" };

export const ACTION_DEFS: readonly ActionDef[] = [
  { id: "lab.learn", group: "test", title: "Learn a repo", does: "Read a repo's docs and code layout, and write down what the app is, how to run it, its rules and its main screens. Nothing is run.", inputs: [REPO], risk: "read", confirm: false, examples: ["learn the demo repo", "understand the repo first"], view: "qa", route: "POST /api/qa/lab/learn" },
  { id: "lab.run", group: "test", title: "Run the QA Lab", does: "Start the repo's development command on this PC, press only ordinary controls in the app, run scenarios, then put the app's data back and write a report.", inputs: [REPO, { name: "set", label: "Scenario set", required: false, kind: "choice", choices: ["none", "quick", "full"] }], risk: "runs-app", confirm: true, examples: ["run the lab on demo", "QA lab on D:\\path\\to\\repo"], view: "qa", route: "POST /api/qa/lab/run" },
  { id: "lab.stop", group: "test", title: "Stop the QA Lab", does: "Stop the QA Lab run that is going; the app's data is still put back.", inputs: [], risk: "changes-state", confirm: false, examples: ["stop the lab"], view: "qa", route: "POST /api/qa/lab/stop" },
  { id: "lab.report", group: "test", title: "Show the latest QA Lab report", does: "Show the verdict, the screens, the failures and what was not covered in the last run.", inputs: [], risk: "read", confirm: false, examples: ["show the lab report", "how did the last lab run go"], view: "qa", route: "GET /api/qa/lab/runs" },
  { id: "lab.restore", group: "test", title: "Put the app's data back", does: "After an interrupted run, put the app's data folder back exactly as it was before the run.", inputs: [], risk: "changes-state", confirm: true, examples: ["restore the app data"], view: "qa", route: "POST /api/qa/lab/restore" },
  { id: "fullqa.run", group: "test", title: "Run Full QA", does: "Click through every control of a running app, including ones that may save or send, in all test layers, and write a result.", inputs: [{ name: "app", label: "Which app", required: true, kind: "text" }], risk: "runs-app", confirm: true, examples: ["QA the Aura app", "do full QA on aura"], view: "runs", route: "POST /api/chats/:id/ask" },
  { id: "scenarios.list", group: "test", title: "List scenarios", does: "List the scenarios in the repo's own scenarios folder, with their sets.", inputs: [REPO], risk: "read", confirm: false, examples: ["list the scenarios for demo"], view: "qa", route: "GET /api/qa/lab/scenarios" },
  { id: "scenarios.run", group: "test", title: "Run the scenarios", does: "Run the quick or the full scenario set in the app and score each answer against what it must contain.", inputs: [REPO, { name: "set", label: "Which set", required: true, kind: "choice", choices: ["quick", "full"] }], risk: "runs-app", confirm: true, examples: ["run the quick scenarios on demo"], view: "qa", route: "POST /api/qa/lab/run" },
  { id: "scenarios.rates", group: "test", title: "Show scenario pass rates", does: "Show the pass rate of the last scenario run and how it compares with the run before.", inputs: [], risk: "read", confirm: false, examples: ["show the pass rates", "compare with the last run"], view: "qa", route: "GET /api/qa/lab/runs/:id" },
  { id: "pr.list", group: "pulls", title: "List pull requests", does: "List the open pull requests in your repos.", inputs: [], risk: "read", confirm: false, examples: ["show the open PRs"], view: "pulls", route: "GET /api/pulls" },
  { id: "pr.explain", group: "pulls", title: "Explain a pull request", does: "Explain a pull request from its files and commits: the main areas, the biggest files and the commits. Nothing is sent to a model.", inputs: [REPO, { name: "number", label: "PR number", required: true, kind: "number" }], risk: "read", confirm: false, examples: ["explain PR 12"], view: "pulls", route: "GET /api/pulls/:repoId/:number/explain" },
  { id: "pr.diff", group: "pulls", title: "Show what a pull request changes", does: "List the files a pull request changes with the lines added and removed.", inputs: [REPO, { name: "number", label: "PR number", required: true, kind: "number" }], risk: "read", confirm: false, examples: ["what changed in PR 12"], view: "pulls", route: "GET /api/pulls/:repoId/:number/diff" },
  { id: "defects.list", group: "work", title: "Show defects", does: "Show the open defects, worst first.", inputs: [], risk: "read", confirm: false, examples: ["show the open defects"], view: "defects", route: "GET /api/defects" },
  { id: "tasks.list", group: "work", title: "Show tasks", does: "Show this chat's to-do list.", inputs: [], risk: "read", confirm: false, examples: ["show my tasks"], view: "followups", route: "GET /api/chats/:id/todos" },
  { id: "tasks.add", group: "work", title: "Add a task", does: "Add a step to this chat's to-do list. It is REO's own data.", inputs: [{ name: "text", label: "The task", required: true, kind: "text" }], risk: "changes-state", confirm: false, examples: ["add a task: check the login screen"], view: "followups", route: "chat" },
  { id: "notes.list", group: "work", title: "Show notes waiting for you", does: "Show the vault notes that are proposed and wait for your approval. Only you make a note active.", inputs: [], risk: "read", confirm: false, examples: ["show the proposed notes"], view: "activity", route: "GET /api/inbox" },
  { id: "health.check", group: "health", title: "Check the tools", does: "Check which QA tools are installed and which are missing.", inputs: [], risk: "read", confirm: false, examples: ["are my tools ok", "check the health"], view: "health", route: "GET /api/health/tools" },
  { id: "health.setup", group: "health", title: "Set up missing tools", does: "Installing is done from your click in the Health page, never from chat. I point you to it.", inputs: [], risk: "read", confirm: false, examples: ["install the missing tools"], view: "health", route: "POST /api/health/setup" },
  { id: "tool.run", group: "files", title: "Use a tool", does: "Use one of the tools listed below (files, documents, web, terminal, memory, skills, charts). Anything that changes data or runs a command shows the exact action first.", inputs: [{ name: "tool", label: "Which tool", required: true, kind: "text" }], risk: "changes-state", confirm: true, examples: ["run git status in demo", "make a CSV of these rows", "write notes.txt in scratch"], view: "tools", route: "chat" },
  { id: "agents.mission", group: "agents", title: "Start a specialist agent", does: "Start the swarm with one or more specialist agents. Start a message with @name, for example @qa or @security.", inputs: [{ name: "task", label: "What to look at", required: true, kind: "text" }], risk: "runs-app", confirm: false, examples: ["@security audit localhost backend safety"], view: "agents", route: "POST /api/reo/mission" },
];

export const getAction = (id: string): ActionDef | undefined => ACTION_DEFS.find((a) => a.id === id);

export type CapabilityKind = "action" | "tool" | "agent" | "skill";
export interface Capability {
  id: string; kind: CapabilityKind; group: string; title: string; does: string;
  inputs: { name: string; label: string; required: boolean }[];
  risk: "read" | "runs-app" | "changes-state";
  confirm: boolean; examples: string[]; view?: string; available: boolean; note?: string;
}

const GROUP_TITLE: Record<string, string> = {
  test: "Test an app", pulls: "Pull requests", work: "Defects, tasks and notes", health: "Health and tools", files: "Files, documents, web and commands", agents: "Specialist agents (start a message with @name)",
  skills: "Skills I follow", ...Object.fromEntries(TOOL_GROUPS.map((g) => [`tool:${g.id}`, `Tools: ${g.title}`])),
};
export const groupTitle = (g: string): string => GROUP_TITLE[g] ?? g;

/** Builds the list from what is registered right now. */
export function buildCatalogue(cfg: GuardConfig, settings: ToolSettings = loadToolSettings(cfg.dataDir)): Capability[] {
  const out: Capability[] = [];
  for (const a of ACTION_DEFS) {
    const off = a.needsShell && !settings.shell;
    out.push({ id: a.id, kind: "action", group: a.group, title: a.title, does: a.does, inputs: a.inputs.map(({ name, label, required }) => ({ name, label, required })), risk: a.risk, confirm: a.confirm, examples: a.examples, ...(a.view ? { view: a.view } : {}), available: !off });
  }
  for (const t of ALL_TOOLS) {
    const st = toolState(t, settings);
    out.push({ id: `tool:${t.id}`, kind: "tool", group: `tool:${t.group}`, title: t.title, does: t.description, inputs: t.inputs.map(({ name, about, required }) => ({ name, label: about, required })), risk: t.risk === "read" ? "read" : "changes-state", confirm: t.confirm, examples: [], view: "tools", available: st.state === "on", ...(st.stateNote ? { note: st.stateNote } : {}) });
  }
  const custom = (() => { try { return listCustomAgents(cfg.dataDir).filter((a) => a.enabled && a.status === "active"); } catch { return []; } })();
  for (const a of PREBUILT_AGENTS) out.push({ id: `agent:${a.id}`, kind: "agent", group: "agents", title: `@${a.id} ${a.name}`, does: a.description, inputs: [], risk: a.riskTier === "read_only" ? "read" : "runs-app", confirm: false, examples: [`@${a.id} look at the latest change`], view: "agents", available: a.enabled });
  for (const a of custom) out.push({ id: `agent:${a.id}`, kind: "agent", group: "agents", title: `@${a.id} ${a.name}`, does: a.description, inputs: [], risk: a.riskTier === "read_only" ? "read" : "runs-app", confirm: false, examples: [], view: "agents", available: true });
  const skills = (() => { try { return listSkills(cfg.root, undefined, generatedSkillsDir(cfg.dataDir)); } catch { return []; } })();
  for (const s of skills) out.push({ id: `skill:${s.name}`, kind: "skill", group: "skills", title: s.name, does: s.description, inputs: [], risk: "read", confirm: false, examples: [], available: true });
  return out;
}

const RISK_WORDS: Record<Capability["risk"], string> = { read: "only looks", "runs-app": "runs an app", "changes-state": "changes something" };

/** The friendly answer to "what can you do?", grouped, from the catalogue. `focus` narrows it to one group's words. */
export function describeCapabilities(cat: Capability[], o: { focus?: string; settings?: ToolSettings } = {}): string {
  const focus = (o.focus ?? "").toLowerCase();
  const order = ["test", "pulls", "work", "health", "files", "agents"];
  const lines: string[] = [];
  const actions = cat.filter((c) => c.kind === "action");
  const matches = focus ? actions.filter((c) => `${c.title} ${c.does} ${c.id}`.toLowerCase().includes(focus)) : actions;
  const shown = matches.length ? matches : actions;
  lines.push(focus && matches.length ? `Here is what I can do about that:` : "Here is what I can do from this chat. Just tell me in your own words.");
  for (const g of order) {
    const rows = shown.filter((c) => c.group === g);
    if (!rows.length) continue;
    lines.push("", `**${groupTitle(g)}**`);
    for (const r of rows) lines.push(`- **${r.title}**: ${r.does}${r.confirm ? " I ask you first." : ""}${r.available ? "" : ` (${r.note ?? "off"})`}`);
  }
  if (!focus || !matches.length) {
    const agents = cat.filter((c) => c.kind === "agent" && c.available);
    if (agents.length) lines.push("", `**${groupTitle("agents")}**`, agents.map((a) => a.title.split(" ")[0]).join(", ") + ".");
    const tools = cat.filter((c) => c.kind === "tool");
    const on = tools.filter((t) => t.available).length;
    lines.push("", `**Tools**: ${tools.length} tools in ${TOOL_GROUPS.length} groups (${on} on). Some stay off until you turn them on in the Tools page${o.settings ? ` (network ${o.settings.network ? "on" : "off"}, terminal ${o.settings.shell ? "on" : "off"})` : ""}.`);
    const skills = cat.filter((c) => c.kind === "skill");
    if (skills.length) lines.push("", `**${groupTitle("skills")}**: ${skills.length}, for example ${skills.slice(0, 4).map((s) => s.title).join(", ")}.`);
  }
  lines.push("", "I ask you before anything that runs an app or a command, or changes something. A question never starts work.");
  return lines.join("\n");
}

export const riskWords = (r: Capability["risk"]): string => RISK_WORDS[r];
