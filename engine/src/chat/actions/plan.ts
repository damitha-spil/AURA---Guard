// Chat actions, step 2: decide what to do with a message. REO's own code decides; a model is asked only to pick an
// action id from the catalogue when the plain rules found none, and its answer is data that is validated here.
//
//   question / correction   never start work. They get an answer, and an offer (clickable) when something fits.
//   instruction             mapped to a catalogue action. Reading runs now. Anything that runs an app or a command, or
//                           changes state, becomes a PROPOSAL the person confirms ("yes" or the Run it button, then
//                           confirmGate shows exactly what will happen).
//   follow-up               "yes" or "no" to the last proposal.
// Missing input (which repo?) is asked in one short question with clickable choices.

import type { CompleteFn } from "../../brain/client.ts";
import { detectFullQa } from "../full-qa-intent.ts";
import type { ChatTurn } from "../answer.ts";
import { maskOutgoing } from "../../mask/mask.ts";
import type { GuardConfig } from "../../types.ts";
import type { ChatCard, CardProposal } from "./chat-card.ts";
import { ACTION_DEFS, buildCatalogue, describeCapabilities, getAction } from "./catalogue.ts";
import type { ActionDef, Capability } from "./catalogue.ts";
import { classifyMessage, norm } from "./kind.ts";
import type { Classified } from "./kind.ts";
import { ALL_TOOLS, getTool, prepareToolCall } from "./tool-host.ts";
import type { ToolSettings } from "./tool-settings.ts";
import type { ToolCtx } from "./tool-types.ts";

export interface Option { id: string; label: string; value: string }
export type Inputs = Record<string, unknown>;

export type Plan =
  | { type: "answer"; text: string; options?: Option[]; card?: ChatCard }
  | { type: "run"; actionId: string; inputs: Inputs }
  | { type: "propose"; actionId: string; inputs: Inputs; text: string; card: ChatCard }
  | { type: "confirmed"; actionId: string; inputs: Inputs }
  | { type: "pass"; reason: string };

export interface PlanInput {
  message: string;
  history: ChatTurn[];
  cfg: GuardConfig;
  settings: ToolSettings;
  /** The card of the last assistant message, if any (a stored proposal waits for yes or no). */
  lastCard?: ChatCard | null;
  /** A QA Lab run is going right now. */
  labRunning?: boolean;
  complete?: CompleteFn | undefined;
  /** Builds the tool context for checking a tool call. */
  toolCtx: (userText: string) => ToolCtx;
  /** Turn the model routing step off (tests, or the owner). */
  modelRouting?: boolean;
}

export interface Match { actionId: string; inputs: Inputs; missing: string[]; defaulted?: boolean; /** "QA something": no target was named, so REO shows the ways it can QA instead of guessing. */ generic?: boolean }

// ---------- finding the repo ----------

const ABS_PATH = /[A-Za-z]:\\[^\s"'`?]+|(?<![\w.])\/(?:[\w.-]+\/)+[\w.-]+/;
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const baseName = (p: string): string => p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";

export function findRepo(raw: string, cfg: GuardConfig): { repoId?: string; repoPath?: string; defaulted?: boolean } | null {
  const text = raw.toLowerCase();
  const abs = ABS_PATH.exec(raw);
  const hit = cfg.repos.find((r) => [r.id, baseName(r.path)].some((n) => n && new RegExp(`(?<![\\w-])${escapeRe(n.toLowerCase())}(?![\\w-])`).test(text)));
  if (hit) return { repoId: hit.id };
  if (abs) return { repoPath: abs[0].replace(/[.,;:!]+$/, "") };
  // "the Aura app": a repo whose id or folder contains the word.
  const words = text.match(/[a-z][a-z0-9-]{2,}/g) ?? [];
  const loose = cfg.repos.find((r) => words.some((w) => w.length >= 4 && (r.id.toLowerCase().includes(w) || baseName(r.path).toLowerCase().includes(w))));
  if (loose && !/^(?:the|this|that|with|from|repo|repository|project|please|lab|test|run|app)$/.test(loose.id.toLowerCase())) return { repoId: loose.id };
  if (cfg.repos.length === 1) return { repoId: cfg.repos[0]!.id, defaulted: true };
  return null;
}

const repoInputs = (r: ReturnType<typeof findRepo>): Inputs => (r?.repoId ? { repoId: r.repoId } : r?.repoPath ? { repoPath: r.repoPath } : {});

// ---------- the plain rules ----------

const SHELL_PROGRAMS = "git|npm|npx|pnpm|yarn|cargo|node|python3?|dotnet|powershell|pwsh|bash|ls|dir|cat|type|get-childitem|get-content|rg|grep|findstr|echo|mkdir|tsc|curl|gh";
const RUN_COMMAND = new RegExp(String.raw`^(?:please |pls |kindly |can you |could you )*(?:run|execute|do)\s*(?:the command|a command|command)?\s*:?\s*(?:\x60([^\x60]+)\x60|((?:${SHELL_PROGRAMS})\b.*))$`, "i");

function parseCommandLine(raw: string, cfg: GuardConfig): Match | null {
  const t = raw.trim().replace(/[?.!]+$/, "");
  const m = RUN_COMMAND.exec(t);
  if (!m) return null;
  let cmd = (m[1] ?? m[2] ?? "").trim();
  let repo = null as ReturnType<typeof findRepo>;
  let shell: string | undefined;
  const tail = /\s+(?:in|on|inside|within|at)\s+(?:the\s+)?(.+?)(?:\s+(?:repo|repository|folder|directory|project))?$/i.exec(cmd);
  if (tail) {
    const found = findRepo(tail[1]!, { ...cfg, repos: cfg.repos });
    if (found && !found.defaulted) { repo = found; cmd = cmd.slice(0, tail.index).trim(); }
  }
  const sh = /\s+(?:using|with|in)\s+(powershell|bash|git bash)\s*$/i.exec(cmd);
  if (sh) { shell = /bash/i.test(sh[1]!) ? "bash" : "powershell"; cmd = cmd.slice(0, sh.index).trim(); }
  if (!cmd) return null;
  if (!repo) repo = cfg.repos.length === 1 ? { repoId: cfg.repos[0]!.id, defaulted: true } : null;
  const args: Inputs = { command: cmd, ...(shell ? { shell } : {}) };
  if (repo?.repoId) args["repo"] = repo.repoId;
  else if (repo?.repoPath) args["path"] = repo.repoPath;
  const needsRepo = /^(?:git|npm|npx|pnpm|yarn|cargo|tsc|gh)\b/i.test(cmd);
  return { actionId: "tool.run", inputs: { tool: "run_shell", args }, missing: needsRepo && !repo ? ["repo"] : [], ...(repo?.defaulted ? { defaulted: true } : {}) };
}

const has = (m: string, re: RegExp): boolean => re.test(m);

/** Deterministic mapping of a message to a catalogue action. Null when no rule fits. */
export function matchAction(raw: string, cfg: GuardConfig, kind: Classified): Match | null {
  const m = norm(raw);
  const cmd = parseCommandLine(raw, cfg);
  if (cmd) return cmd;
  const repo = (): ReturnType<typeof findRepo> => findRepo(raw, cfg);
  const withRepo = (actionId: string, extra: Inputs = {}): Match => {
    const r = repo();
    return { actionId, inputs: { ...repoInputs(r), ...extra }, missing: r ? [] : ["repo"], ...(r?.defaulted ? { defaulted: true } : {}) };
  };
  const prNo = /\b(?:pr|pull request|pull)\s*#?(\d{1,9})\b/.exec(m)?.[1];

  if (has(m, /\b(?:stop|cancel|abort|end)\b.*\b(?:lab|qa lab|lab run|test run)\b/)) return { actionId: "lab.stop", inputs: {}, missing: [] };
  if (has(m, /\brestore\b.*\b(?:app|data|lab)\b|\bput (?:the )?(?:app'?s? )?data back\b/)) return { actionId: "lab.restore", inputs: {}, missing: [] };
  if (has(m, /\bpass rates?\b|\bscenario (?:results?|scores?|rates?)\b|\bcompare\b.*\blast run\b/)) return { actionId: "scenarios.rates", inputs: {}, missing: [] };
  if (has(m, /\b(?:last|latest) (?:qa )?lab (?:run|report|result)\b|\b(?:show|open|see|get)\b[^.?!]*\b(?:qa )?lab (?:report|result)s?\b|\bhow did\b[^.?!]*\blab\b/)) return { actionId: "lab.report", inputs: {}, missing: [] };
  if (has(m, /\b(?:list|show|what are)\b[^.?!]*\bscenarios\b/)) return withRepo("scenarios.list");
  if (has(m, /\b(?:run|start|launch)\b[^.?!]*\bscenarios?\b/)) {
    const set = /\bfull\b/.test(m) ? "full" : "quick";
    return withRepo("scenarios.run", { set });
  }
  if (has(m, /\b(?:learn|study|understand|read up on|get to know)\b[^.?!]*\b(?:repo|repository|codebase|project)\b|\bunderstand[- ]repo[- ]first\b/)) return withRepo("lab.learn");
  if (has(m, /\b(?:run|start|launch|kick off)\b[^.?!]*\b(?:qa )?lab\b|\bautonomous qa\b|\blab run\b/)) return withRepo("lab.run");
  const full = kind.kind === "question" && !kind.polite ? null : detectFullQa(raw);
  if (full) return { actionId: "fullqa.run", inputs: { app: full.app }, missing: [] };
  if (prNo && has(m, /\b(?:explain|summar|what is|what'?s|describe|tell me about)\b/)) return withRepo("pr.explain", { number: Number(prNo) });
  if (prNo && has(m, /\bdiff\b|\bwhat changed\b|\bchanges?\b|\bfiles\b|\bshow\b/)) return withRepo("pr.diff", { number: Number(prNo) });
  if (has(m, /\b(?:prs|pull requests)\b/) && has(m, /\b(?:list|show|open|what|any|which|give)\b/)) return { actionId: "pr.list", inputs: {}, missing: [] };
  if (has(m, /\bdefects?\b/) && has(m, /\b(?:list|show|open|any|what|which|give)\b/)) return { actionId: "defects.list", inputs: {}, missing: [] };
  const add = /^(?:please )?(?:add|create|make)\s+(?:a\s+|an\s+)?(?:task|todo|to-do)\s*[:\-]?\s+(.+)$/i.exec(raw.trim());
  if (add) return { actionId: "tasks.add", inputs: { text: add[1]!.trim().slice(0, 160) }, missing: [] };
  if (has(m, /\b(?:tasks|to-?dos?|to-?do list)\b/) && has(m, /\b(?:list|show|what|my|open)\b/)) return { actionId: "tasks.list", inputs: {}, missing: [] };
  if (has(m, /\bnotes?\b/) && has(m, /\b(?:proposed|waiting|pending|approve|review)\b/)) return { actionId: "notes.list", inputs: {}, missing: [] };
  if (has(m, /\b(?:install|set ?up)\b[^.?!]*\btools?\b/)) return { actionId: "health.setup", inputs: {}, missing: [] };
  if (has(m, /\b(?:health|tools? (?:are|is)? ?(?:ok|okay|installed|missing|fine|ready)|(?:installed|missing) tools|is everything installed)\b/)) return { actionId: "health.check", inputs: {}, missing: [] };
  // "QA something": the person wants a test but named nothing REO can run.
  if (kind.howTo && /\b(?:qa|test|testing|lab)\b/.test(m) && !/\b(?:pr|pull request|branch|commit|diff|change|plan|cases?)\b/.test(m)) return withRepo("lab.run");
  // "QA something": the person wants a test but named nothing REO can run. Show the choices; never guess a target.
  const bareQa = /^(?:(?:please|pls|can you|could you|would you|will you|can we|hey|ok|okay|so)[ ,]+)*(?:qa|test|run qa|do (?:a )?qa)\s*(?:something|anything|an app|the app|my app|some app|stuff)?\s*[?.!]*$/.test(m);
  const politeQa = kind.polite && /\b(?:qa|test|run the lab)\b/.test(m) && !/\b(?:pr|pull request|branch|commit|diff|change)\b/.test(m);
  if (bareQa || politeQa) return { ...withRepo("lab.run"), generic: true };
  return null;
}

const ABILITY = /\bwhat (?:can|could|all can) (?:you|reo) do\b|\bwhat do you do\b|\bwhat are you (?:able|capable)\b|\b(?:your|reo'?s) (?:abilities|capabilities|features)\b|^help\b|\bwhat (?:are )?(?:your|the) (?:tools|skills)\b|\bhow can you help\b|\bwhat features\b/;

// ---------- words ----------

const repoChips = (cfg: GuardConfig, make: (id: string) => string): Option[] =>
  cfg.repos.slice(0, 5).map((r, i) => ({ id: `r${i}`, label: r.id, value: make(r.id) }));

const instructionFor = (a: ActionDef, inputs: Inputs, repoId?: string): string => {
  const r = repoId ?? (typeof inputs["repoId"] === "string" ? inputs["repoId"] : typeof inputs["repoPath"] === "string" ? inputs["repoPath"] : "");
  switch (a.id) {
    case "lab.learn": return `learn the ${r} repo`;
    case "lab.run": return `run the lab on ${r}`;
    case "scenarios.list": return `list the scenarios for ${r}`;
    case "scenarios.run": return `run the ${String(inputs["set"] ?? "quick")} scenarios on ${r}`;
    case "pr.explain": return `explain PR ${String(inputs["number"] ?? "")} in ${r}`;
    case "pr.diff": return `what changed in PR ${String(inputs["number"] ?? "")} in ${r}`;
    case "fullqa.run": return `QA the ${String(inputs["app"])} app`;
    default: return a.examples[0] ?? a.title;
  }
};

function askMissing(a: ActionDef, missing: string[], cfg: GuardConfig, inputs: Inputs, why: string): Plan {
  if (missing.includes("repo")) {
    const chips = repoChips(cfg, (id) => instructionFor(a, inputs, id));
    const none = cfg.repos.length === 0;
    return {
      type: "answer",
      text: `${why}${none ? "No repos are set up in REO yet. Add one in Settings, or give me the full folder path." : "Which repo should I use?"}`,
      ...(chips.length ? { options: chips } : {}),
    };
  }
  return { type: "answer", text: `${why}I need one more thing: ${missing.join(", ")}.` };
}

const riskPhrase = (a: ActionDef): string =>
  a.risk === "runs-app" ? "It runs an app on this PC." : a.risk === "changes-state" ? "It changes something." : "";

function proposalCard(a: ActionDef, inputs: Inputs, extra: Partial<CardProposal> = {}): ChatCard {
  const where = String(inputs["repoId"] ?? inputs["repoPath"] ?? inputs["app"] ?? "this PC");
  const proposal: CardProposal = { actionId: a.id, inputs, what: a.does, where, risk: a.risk, ...extra };
  return {
    kind: "proposal", title: a.title, status: "proposed",
    summary: `${a.does} ${riskPhrase(a)}`.trim(),
    facts: [{ label: "Where", value: where }, { label: "Risk", value: a.risk === "read" ? "Only reads" : a.risk === "runs-app" ? "Runs an app" : "Changes something", tone: a.risk === "read" ? "good" : "warn" }],
    proposal,
    ...(a.view ? { links: [{ label: "Open the full view", view: a.view }] } : {}),
  };
}

// ---------- a tool call becomes a proposal ----------

async function planTool(match: Match, i: PlanInput, kind: Classified): Promise<Plan> {
  const a = getAction("tool.run")!;
  const toolId = String((match.inputs["tool"] as string) ?? "");
  const args = (match.inputs["args"] ?? {}) as Inputs;
  const tool = getTool(toolId);
  if (!tool) return { type: "answer", text: "I do not have a tool by that name. Ask me what I can do to see the list." };
  if (match.missing.length) return askMissing(a, match.missing, i.cfg, match.inputs, "");
  const p = await prepareToolCall(toolId, args, i.toolCtx(i.message));
  if (!p.ok) {
    const off = tool.gate && !i.settings[tool.gate];
    return { type: "answer", text: off ? `${p.refused} I have not run anything.` : `I will not do that: ${p.refused}`,
      ...(off ? { card: { kind: "info", title: tool.title, status: "info", summary: p.refused, links: [{ label: "Open Tools", view: "tools" }] } } : {}) };
  }
  if (!p.needsConfirm) {
    // Nothing to confirm: a read, REO's own data, or a read-only command the owner allowed to run without asking.
    const onlyAsked = kind.kind === "question" && !kind.polite && tool.risk !== "read";
    if (!onlyAsked) return { type: "run", actionId: "tool.run", inputs: match.inputs };
  }
  const sends = (p.preview?.sends ?? {}) as Record<string, unknown>;
  const command = typeof sends["command"] === "string" ? sends["command"] : typeof sends["script"] === "string" ? sends["script"] : undefined;
  const card = proposalCard({ ...a, title: tool.title, does: p.preview?.what ?? tool.description, risk: tool.risk === "read" ? "read" : "changes-state" }, match.inputs, {
    what: p.preview?.what ?? tool.description, where: p.preview?.where ?? "this PC", ...(command ? { command } : {}), ...(p.preview?.diff ? { diff: p.preview.diff } : {}),
  });
  if (kind.kind === "question") {
    return { type: "answer", text: `Yes, I can. This is what I would do. Nothing has been started. Say "yes" to go on.`, card };
  }
  return { type: "propose", actionId: "tool.run", inputs: match.inputs, text: `This is what I would do. Nothing has been started yet. Say "yes" or press Run it, and I will show you the exact action once more before it starts.`, card };
}

// ---------- the model picks an action id (only when the rules found none) ----------

const HINT = /\b(?:lab|scenario|pull request|prs?|defect|task|note|health|tool|repo|restore|agent|swarm|report|command|shell|terminal|script|file|csv|excel|word|pdf|powerpoint|pptx|chart|diagram|memory|remember|skill|search|web|browse|folder)\b/i;

function pickJson(text: string): Record<string, unknown> | null {
  const s = text.indexOf("{");
  const e = text.lastIndexOf("}");
  if (s < 0 || e <= s) return null;
  try { const v: unknown = JSON.parse(text.slice(s, e + 1)); return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null; } catch { return null; }
}

export async function routeWithModel(i: PlanInput): Promise<Match | null> {
  if (!i.complete || i.modelRouting === false || !HINT.test(i.message) || !maskOutgoing(i.message).ok) return null;
  const lines = [
    ...ACTION_DEFS.filter((a) => !["tool.run", "agents.mission", "health.setup"].includes(a.id)).map((a) => `${a.id}: ${a.does} inputs: ${a.inputs.map((x) => x.name).join(", ") || "none"}`),
    ...ALL_TOOLS.map((t) => `tool ${t.id}: ${t.description} args: ${t.inputs.map((x) => x.name).join(", ") || "none"}`),
  ];
  const system = [
    "You choose which REO action fits one message. Reply with ONE JSON object and nothing else: {\"action\": \"<id>\" or null, \"tool\": \"<tool id>\" (only when action is tool.run), \"inputs\": {...}}.",
    "Use null when the message is a question, a complaint, small talk, or fits no action. Never invent values: leave an input out if the message does not give it.",
    "Actions:", ...lines,
  ];
  let text: string;
  try {
    text = (await i.complete({ role: "chat-router", system, user: i.message.slice(0, 2000), maxTokens: 400 })).text;
  } catch {
    return null;
  }
  const j = pickJson(text);
  if (!j || typeof j["action"] !== "string") return null;
  const id = j["action"] as string;
  const inputsIn = (j["inputs"] && typeof j["inputs"] === "object" ? (j["inputs"] as Inputs) : {});
  if (id === "tool.run") {
    const tool = getTool(String(j["tool"] ?? ""));
    if (!tool) return null;
    const args: Inputs = {};
    for (const inp of tool.inputs) {
      const v = inputsIn[inp.name];
      if (typeof v === "string") args[inp.name] = v.slice(0, 20000);
      else if (typeof v === "number" || typeof v === "boolean") args[inp.name] = v;
      else if (Array.isArray(v) || (v && typeof v === "object")) args[inp.name] = v;
    }
    args["fromModel"] = true;
    const r = typeof args["repo"] === "string" ? findRepo(args["repo"] as string, i.cfg) : null;
    if (typeof args["repo"] === "string") { if (r?.repoId) args["repo"] = r.repoId; else delete args["repo"]; }
    return { actionId: "tool.run", inputs: { tool: tool.id, args }, missing: [] };
  }
  const def = getAction(id);
  if (!def || def.id === "tool.run") return null;
  const inputs: Inputs = {};
  for (const inp of def.inputs) {
    const v = inputsIn[inp.name];
    if (inp.kind === "repo") continue;
    if (typeof v === "string" || typeof v === "number") inputs[inp.name] = typeof v === "string" ? v.slice(0, 300) : v;
  }
  const missing: string[] = [];
  if (def.inputs.some((x) => x.kind === "repo")) {
    const r = findRepo(String(inputsIn["repo"] ?? "") + " " + i.message, i.cfg);
    if (r) Object.assign(inputs, repoInputs(r)); else missing.push("repo");
  }
  for (const inp of def.inputs) if (inp.required && inp.kind !== "repo" && inputs[inp.name] === undefined) missing.push(inp.name);
  return { actionId: def.id, inputs, missing };
}

// ---------- the planner ----------

const CORRECTION_TEXT = (running: boolean): string =>
  `Sorry about that. You are right: I will only start something when you tell me to, and a question gets an answer. Nothing was started by this message.${running ? " A QA Lab run is going right now. Say \"stop the lab\" if you want it ended." : ""}`;

export async function planChat(i: PlanInput): Promise<Plan> {
  const kind = classifyMessage(i.message, i.history);
  const cat = (): Capability[] => buildCatalogue(i.cfg, i.settings);
  const proposal = i.lastCard && i.lastCard.status === "proposed" ? i.lastCard.proposal ?? null : null;

  if (kind.kind === "follow-up") {
    if (proposal && kind.reply === "yes") return { type: "confirmed", actionId: proposal.actionId, inputs: proposal.inputs };
    if (proposal && kind.reply === "no") return { type: "answer", text: "Okay. I will not do it, and nothing was started. Tell me if you want something else." };
    if (kind.reply === "no" && i.labRunning && /^(?:stop|cancel)/.test(norm(i.message))) return { type: "run", actionId: "lab.stop", inputs: {} };
    return { type: "pass", reason: "a short reply with nothing waiting for it" };
  }
  if (kind.kind === "correction") return { type: "answer", text: CORRECTION_TEXT(i.labRunning === true) };

  if (ABILITY.test(norm(i.message))) {
    const focus = /\b(?:qa|test)/i.test(i.message) ? "qa" : undefined;
    return { type: "answer", text: describeCapabilities(cat(), { settings: i.settings, ...(focus ? { focus } : {}) }) };
  }

  let match = kind.kind === "question" || kind.kind === "instruction" ? matchAction(i.message, i.cfg, kind) : null;
  if (!match && kind.kind === "instruction") match = await routeWithModel(i);
  if (!match) return { type: "pass", reason: kind.kind === "other" ? "no clear request" : "nothing in the catalogue fits" };

  const a = getAction(match.actionId);
  if (!a) return { type: "pass", reason: "unknown action" };

  if (a.id === "tool.run") return planTool(match, i, kind);

  const offer = (text: string): Plan => {
    const first = instructionFor(a, match!.inputs);
    return { type: "answer", text, options: [{ id: "o0", label: a.title, value: first }] };
  };

  // "QA something" with no target: the ways REO can QA, as choices. Nothing starts.
  if (match.generic) {
    const chips: Option[] = [{ id: "q0", label: "QA the latest change (write test cases)", value: "QA the latest change" }, ...repoChips(i.cfg, (id) => `run the lab on ${id}`).map((o, k) => ({ ...o, id: `q${k + 1}`, label: `Run the QA Lab on ${o.label}` }))];
    return { type: "answer", text: "Yes, I can QA in two ways. I can write test cases for a change, or I can run the QA Lab: it starts a repo's app on this PC and tests it, and I ask you first. I will not start anything until you tell me to. Which one do you want?", options: chips.slice(0, 6) };
  }

  // Questions: an answer, and an offer. Only a plain read-only look is done at once.
  if (kind.kind === "question") {
    if (kind.howTo) return { type: "answer", text: `${describeCapabilities(cat(), { focus: a.group === "test" ? "qa" : a.title.split(" ")[0]!.toLowerCase(), settings: i.settings }).split("\n").slice(0, 8).join("\n")}\n\nTo do it, just tell me, for example: "${a.examples[0]}".` };
    if (a.risk === "read" && !match.missing.length && a.id !== "health.setup") return { type: "run", actionId: a.id, inputs: match.inputs };
    if (match.missing.length) return askMissing(a, match.missing, i.cfg, match.inputs, `Yes, I can: ${a.does} I will not start anything until you tell me to. `);
    return offer(`Yes, I can: ${a.does} ${a.confirm ? "I ask you first. " : ""}Nothing has been started. Press the button or tell me to go ahead.`);
  }

  // Instructions.
  if (match.missing.length) return askMissing(a, match.missing, i.cfg, match.inputs, "");
  if (a.risk === "read" || (!a.confirm && a.risk === "changes-state")) return { type: "run", actionId: a.id, inputs: match.inputs };
  const card = proposalCard(a, match.inputs);
  const defaulted = match.defaulted ? ` (I picked ${String(match.inputs["repoId"])}, the only repo in REO.)` : "";
  return { type: "propose", actionId: a.id, inputs: match.inputs, text: `Here is what I would do${defaulted}. Nothing has been started yet. Say "yes" or press Run it, and I will show you the details once more before it starts.`, card };
}
