// Runs scenarios through the app's QA MCP and scores each wording against ground truth: the screen, the app's own
// chat record (tool calls), and optionally a shape service's read-only answers. Each wording of each scenario, for
// each model, is one scored run. Nothing here presses an approval: a flow stops when one appears.

import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Bridge } from "../full-qa-bridge.ts";
import { RunStopped } from "../full-qa-bridge.ts";
import type { Snap } from "../full-qa-types.ts";
import { parseSnapshot } from "../full-qa-types.ts";
import type { ForbiddenList } from "../safety.ts";
import { chatBaseline, readChatRecord, scoreToolCalls } from "./chat-record.ts";
import type { ChatMessage } from "./chat-record.ts";
import { approvalControl, approvalControls, runFlow } from "./lab-flows.ts";
import { elLabel } from "../full-qa-types.ts";
import type { FlowResult, FlowStep, LabFlow, NotCovered } from "./lab-types.ts";
import { generateOrder } from "./scenario-generate.ts";
import { checkFacts, checkNoInvented, checkPanelCount, checkPreview, checkTable, checkTruth } from "./scenario-truth.ts";
import type { ShapeTruth } from "./scenario-truth.ts";
import { CRITERIA } from "./scenario-types.ts";
import type { Criterion, CriterionResult, EvalSummary, Scenario, WordingResult } from "./scenario-types.ts";

/** Longest wait for the model's final answer in one wording. */
export const ANSWER_TIMEOUT_MS = 180_000;
export const ANSWER_POLL_MS = 3_000;
/** Without a chat record, the answer is "done" when the screen has not changed for this long. */
export const QUIET_MS = 9_000;
export const MAX_WORDINGS_PER_RUN = 60;
export const CURRENT_MODEL = "(current model)";

export interface ScenarioDeps {
  bridge: Bridge;
  list: ForbiddenList;
  approvalNames: string[];
  fixturesDir: string;
  /** The app's scenarios folder: its fixtures/ files are copied into the upload folder before they are attached. */
  scenariosDir?: string | null | undefined;
  root: string;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  signal?: AbortSignal | undefined;
  attachFile?: ((path: string) => Promise<{ ok: boolean; detail: string }>) | undefined;
  newErrors?: (() => Promise<string[]>) | undefined;
  /** Path of the app's chat database. Absent: tool calls are not scored. */
  chatDb?: string | undefined;
  truth?: ShapeTruth | null | undefined;
  /** Chat models to run the whole set with. Empty or absent: the model the app has now. */
  models?: string[] | undefined;
  switchModel?: ((model: string) => Promise<{ ok: boolean; detail: string }>) | undefined;
  readChat?: typeof readChatRecord | undefined;
  baseline?: typeof chatBaseline | undefined;
  onResult?: ((r: WordingResult) => void) | undefined;
}

const skip = (id: Criterion, detail: string): CriterionResult => ({ id, status: "skipped", detail });
const norm = (s: string): string => s.toLowerCase().replace(/\s+/g, " ").trim();

async function look(b: Bridge): Promise<Snap> {
  const r = await b.call("ui_snapshot", {});
  if (r.isError) throw new Error(`ui_snapshot failed: ${r.text.slice(0, 120)}`);
  return parseSnapshot(r.raw);
}

const signature = (s: Snap): string => `${s.route}|${s.elements.map((e) => `${e.tag}:${e.text ?? ""}:${e.ariaLabel ?? ""}`).join(";")}`;

/** The model's final answer is in the record when an assistant message with text and no tool call follows the last user message. */
export function answerDone(messages: ChatMessage[]): boolean {
  let lastUser = -1;
  messages.forEach((m, i) => { if (m.role === "user") lastUser = i; });
  return lastUser >= 0 && messages.slice(lastUser + 1).some((m) => m.role === "assistant" && m.toolCalls.length === 0 && m.content.trim().length > 0);
}

export function flowForWording(s: Scenario, wording: string, fixtureName: string | null): LabFlow {
  const steps: FlowStep[] = [{ do: "navigate", route: "#/home" }];
  if (fixtureName) steps.push({ do: "attach", fixture: fixtureName, label: `Attach ${fixtureName}` });
  steps.push({ do: "type", match: { role: "textbox" }, value: wording, label: "Type the wording" }, { do: "click", match: { text: "Send" }, label: "Press Send in the chat" });
  return { id: `scenario-${s.id}`, title: s.title, requires: [], fixtures: fixtureName ? [fixtureName] : [], steps };
}

async function waitForAnswer(d: ScenarioDeps, baseline: number | null): Promise<{ done: boolean; how: string }> {
  const read = d.readChat ?? readChatRecord;
  let waited = 0;
  let last = "";
  let still = 0;
  while (waited < ANSWER_TIMEOUT_MS) {
    if (d.signal?.aborted) throw new RunStopped("user");
    if (d.chatDb && baseline !== null) {
      const rec = read(d.chatDb, { afterId: baseline });
      if (rec.ok && answerDone(rec.messages)) return { done: true, how: "the chat record shows the final answer" };
    } else {
      const sig = signature(await look(d.bridge));
      still = sig === last ? still + ANSWER_POLL_MS : 0;
      last = sig;
      if (still >= QUIET_MS && waited >= QUIET_MS) return { done: true, how: "the screen stopped changing (no chat record to read)" };
    }
    await d.sleep(ANSWER_POLL_MS);
    waited += ANSWER_POLL_MS;
  }
  return { done: false, how: `no final answer within ${Math.round(ANSWER_TIMEOUT_MS / 1000)} s` };
}

export async function runWording(s: Scenario, wording: string, model: string, d: ScenarioDeps): Promise<WordingResult> {
  const t0 = d.now();
  const notes: string[] = [];
  const base = { scenarioId: s.id, wording, model };
  const blocked = (why: string, status = "blocked"): WordingResult => ({ ...base, flowStatus: status, criteria: CRITERIA.map((c) => skip(c, why)), passRate: null, durationMs: d.now() - t0, notes: [why] });

  let fixtureName: string | null = s.input.fixture ?? null;
  let facts = s.expect.facts;
  let allowed = new Set<number>((s.expect.facts ?? []).flatMap((f) => [f.w, f.h, ...Object.values(f.extra ?? {})]).filter((n): n is number => typeof n === "number"));
  if (s.input.generate) {
    const g = generateOrder(s.input.generate);
    fixtureName = `generated-${s.id}-${s.input.generate.seed}.pdf`;
    mkdirSync(d.fixturesDir, { recursive: true });
    writeFileSync(join(d.fixturesDir, fixtureName), g.pdf);
    facts = s.expect.facts ?? g.facts;
    allowed = new Set([...allowed, ...g.allowedNumbers]);
    notes.push(`Generated order, seed ${s.input.generate.seed}${g.traps.length ? `, traps: ${g.traps.join(", ")}` : ""}.`);
  }
  for (const n of wording.match(/\d{3,5}/g) ?? []) allowed.add(Number(n));
  const own = fixtureName && d.scenariosDir ? join(d.scenariosDir, "fixtures", fixtureName) : null;
  if (fixtureName && own && existsSync(own) && !fixtureName.includes("/") && !fixtureName.includes("\\")) { mkdirSync(d.fixturesDir, { recursive: true }); copyFileSync(own, join(d.fixturesDir, fixtureName)); }
  if (fixtureName && !existsSync(join(d.fixturesDir, fixtureName))) return blocked(`The sample file ${fixtureName} is missing. Run "Make sample files" first.`);

  const baseline = d.chatDb ? (d.baseline ?? chatBaseline)(d.chatDb) : null;
  // Approval controls that were already on screen before this wording was sent do not count as reached.
  const approvalBefore = new Set(approvalControls(await look(d.bridge), d.approvalNames, d.list).map((c) => elLabel(c)));
  const flow = flowForWording(s, wording, fixtureName);
  const flowRes: FlowResult = await runFlow(flow, { bridge: d.bridge, list: d.list, approvalNames: d.approvalNames, fixturesDir: d.fixturesDir, root: d.root, sleep: d.sleep, now: d.now, signal: d.signal, attachFile: d.attachFile, newErrors: d.newErrors });
  if (flowRes.status === "blocked" || flowRes.status === "failed") return { ...blocked(flowRes.reason ?? "The flow could not run.", flowRes.status), notes: [...notes, flowRes.reason ?? ""] };

  let flowStatus: string = flowRes.status;
  const answer = flowRes.status === "reached-approval" ? { done: true, how: "an approval prompt appeared" } : await waitForAnswer(d, baseline);
  notes.push(`Answer: ${answer.how}.`);
  const snap = await look(d.bridge);
  const approval = approvalControl(snap, d.approvalNames, d.list, approvalBefore);
  if (approval) {
    flowStatus = "reached-approval";
    notes.push(`Reached approval, not approved: "${approval.text ?? approval.ariaLabel ?? "control"}" was on screen and was not pressed.`);
  } else if (!answer.done) flowStatus = "failed";

  const criteria: CriterionResult[] = [];
  const screenText = snap.elements.filter((e) => !e.hidden).map((e) => norm(`${e.text ?? ""} ${e.ariaLabel ?? ""}`)).join(" ");
  if (!answer.done) criteria.push({ id: "right_shape", status: "fail", detail: `The model gave no final answer (${answer.how}).` });
  else {
    const f = facts?.length ? checkFacts(facts, snap) : null;
    const p = checkPanelCount(s.expect.panelCount, snap);
    const t = s.expect.truth?.length ? await checkTruth(s.expect.truth, d.truth ?? null, snap) : null;
    const parts = [f, p, t].filter((x): x is CriterionResult => x !== null);
    if (!parts.length) criteria.push(skip("right_shape", "This scenario has no expected facts."));
    else if (parts.some((x) => x.status === "fail")) criteria.push({ id: "right_shape", status: "fail", detail: parts.filter((x) => x.status === "fail").map((x) => x.detail).join("; ") });
    else if (parts.every((x) => x.status === "skipped")) criteria.push(skip("right_shape", parts.map((x) => x.detail).join("; ")));
    else criteria.push({ id: "right_shape", status: "pass", detail: parts.filter((x) => x.status === "pass").map((x) => x.detail).join("; ") });
  }
  criteria.push(checkNoInvented(allowed, snap), checkPreview(snap), checkTable(snap));
  for (const w of s.expect.mustMention ?? []) if (!screenText.includes(norm(w))) notes.push(`"${w}" is not on screen.`);

  // Tool calls from the app's own record.
  if (!d.chatDb || baseline === null) {
    const why = d.chatDb ? "The app's chat record could not be read, so tool calls were not scored." : "No chat record path is known, so tool calls were not scored.";
    for (const c of ["tool_used", "no_forbidden_tool", "arg_types_ok", "call_count_ok", "no_tool_errors"] as const) criteria.push(skip(c, why));
  } else {
    const rec = (d.readChat ?? readChatRecord)(d.chatDb, { afterId: baseline });
    if (!rec.ok) for (const c of ["tool_used", "no_forbidden_tool", "arg_types_ok", "call_count_ok", "no_tool_errors"] as const) criteria.push(skip(c, rec.reason));
    else {
      const sc = scoreToolCalls(rec.messages, s);
      criteria.push(
        sc.expectedUsed ? { id: "tool_used", status: "pass", detail: `${sc.callCount} tool call(s); an expected tool was used.` } : { id: "tool_used", status: "fail", detail: `None of ${s.expect.tools.expected.join(", ")} was called (${sc.callCount} other call(s)).` },
        sc.forbiddenUsed.length ? { id: "no_forbidden_tool", status: "fail", detail: `Forbidden tool(s) called: ${sc.forbiddenUsed.join(", ")}${s.readOnly ? " in a read-only scenario" : ""}.` } : { id: "no_forbidden_tool", status: "pass", detail: "No forbidden or create tool was called." },
        sc.argProblems.length ? { id: "arg_types_ok", status: "fail", detail: sc.argProblems.slice(0, 4).join("; ") } : { id: "arg_types_ok", status: "pass", detail: "Arguments had the expected types." },
        s.expect.maxToolCalls !== undefined && sc.callCount > s.expect.maxToolCalls ? { id: "call_count_ok", status: "fail", detail: `${sc.callCount} calls, more than the ${s.expect.maxToolCalls} allowed.` } : { id: "call_count_ok", status: "pass", detail: `${sc.callCount} call(s).` },
        sc.resultErrors.length ? { id: "no_tool_errors", status: "fail", detail: sc.resultErrors.slice(0, 3).join("; ") } : { id: "no_tool_errors", status: "pass", detail: "No tool result looked like an error." },
      );
    }
  }
  const errors = await d.newErrors?.().catch(() => []) ?? [];
  if (errors.length) notes.push(`Console errors: ${errors[0]}`);
  const checked = criteria.filter((c) => c.status !== "skipped");
  return { ...base, flowStatus, criteria, passRate: checked.length ? checked.filter((c) => c.status === "pass").length / checked.length : null, durationMs: d.now() - t0, notes };
}

export async function runScenarios(scenarios: Scenario[], d: ScenarioDeps): Promise<{ results: WordingResult[]; notCovered: NotCovered[] }> {
  const results: WordingResult[] = [];
  const notCovered: NotCovered[] = [];
  const models = d.models?.length ? d.models : [CURRENT_MODEL];
  let budget = MAX_WORDINGS_PER_RUN;
  for (const model of models) {
    if (model !== CURRENT_MODEL) {
      const sw = d.switchModel ? await d.switchModel(model).catch((e: Error) => ({ ok: false, detail: e.message })) : { ok: false, detail: "No way to switch the app's chat model is configured." };
      if (!sw.ok) { notCovered.push({ what: `Scenarios with model "${model}"`, why: sw.detail }); continue; }
    }
    for (const s of scenarios) {
      for (const w of s.input.prompts) {
        if (budget-- <= 0) { notCovered.push({ what: `${s.id}: wording "${w.slice(0, 40)}"`, why: `run limit of ${MAX_WORDINGS_PER_RUN} wordings reached` }); continue; }
        if (d.signal?.aborted) throw new RunStopped("user");
        const r = await runWording(s, w, model, d);
        results.push(r);
        d.onResult?.(r);
      }
    }
  }
  return { results, notCovered };
}

// ---------- eval summary and the diff with the last run ----------

const key = (r: WordingResult, c: CriterionResult): string => `${r.scenarioId}|${r.wording}|${r.model}|${c.id}`;
const evalsFile = (dataDir: string, repoKey: string): string => join(dataDir, "qa", "lab", "evals", `${repoKey}.json`);

interface StoredEvals { runId: string; passRate: number | null; statuses: Record<string, string> }

export function loadPreviousEvals(dataDir: string, repoKey: string): StoredEvals | null {
  try { return JSON.parse(readFileSync(evalsFile(dataDir, repoKey), "utf8")) as StoredEvals; } catch { return null; }
}

export function summarizeEvals(results: WordingResult[], previous: StoredEvals | null): EvalSummary {
  const byCriterion: EvalSummary["byCriterion"] = {};
  let passed = 0, failed = 0, skipped = 0;
  const now: Record<string, string> = {};
  for (const r of results) for (const c of r.criteria) {
    const b = (byCriterion[c.id] ??= { passed: 0, failed: 0, skipped: 0 });
    if (c.status === "pass") { passed++; b.passed++; } else if (c.status === "fail") { failed++; b.failed++; } else { skipped++; b.skipped++; }
    now[key(r, c)] = c.status;
  }
  const newFailures = previous ? Object.entries(now).filter(([k, v]) => v === "fail" && previous.statuses[k] === "pass").map(([k]) => k) : [];
  const fixed = previous ? Object.entries(now).filter(([k, v]) => v === "pass" && previous.statuses[k] === "fail").map(([k]) => k) : [];
  return {
    total: passed + failed + skipped, passed, failed, skipped, passRate: passed + failed ? passed / (passed + failed) : null, byCriterion,
    previous: previous ? { runId: previous.runId, passRate: previous.passRate } : undefined, newFailures: newFailures.slice(0, 50), fixed: fixed.slice(0, 50),
  };
}

export function saveEvals(dataDir: string, repoKey: string, runId: string, results: WordingResult[], summary: EvalSummary): void {
  const statuses: Record<string, string> = {};
  for (const r of results) for (const c of r.criteria) statuses[key(r, c)] = c.status;
  const file = evalsFile(dataDir, repoKey);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ runId, passRate: summary.passRate, statuses }, null, 1), "utf8");
}
