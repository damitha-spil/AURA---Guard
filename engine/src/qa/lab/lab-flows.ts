// QA Lab phase 4: flows. A flow is data (qa/lab-flows.json): steps run through the app's QA MCP, every click
// judged by qa/forbidden-actions.json (tier 1). A flow ends with "reached approval, not approved" when a control
// that would approve or write to an ERP is on screen. It never presses that control. A step that cannot be done
// with the tools the app has is "blocked" with the fix, never "passed".

import { existsSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { GUARD_ROOT } from "../../config.ts";
import type { Bridge } from "../full-qa-bridge.ts";
import { RunStopped } from "../full-qa-bridge.ts";
import type { Snap, SnapEl } from "../full-qa-types.ts";
import { classifyRisk, elLabel, isPassword, isTextInput, parseSnapshot } from "../full-qa-types.ts";
import type { ForbiddenList } from "../safety.ts";
import { judgeActionByTier, matchForbiddenText } from "../safety.ts";
import type { FlowMatch, FlowResult, FlowStep, FlowStepResult, LabFlow, LabFlowsFile } from "./lab-types.ts";

/** Longest a single wait may run, so a flow always ends. */
export const MAX_WAIT_MS = 120_000;
export const DEFAULT_WAIT_MS = 15_000;
/** The page tool waits at most this long per call (the app caps it at 8 s). */
const WAIT_CHUNK_MS = 8_000;
/** Longest text typed into a field by a flow (a fixture text is cut here). */
export const MAX_TYPED_CHARS = 4_000;
export const MAX_FLOW_STEPS = 40;

const STEP_KINDS = new Set(["navigate", "click", "type", "attach", "wait_text", "assert_text", "assert_visible", "stop_at_approval"]);

function validFlow(f: unknown): f is LabFlow {
  const x = f as Partial<LabFlow> | null;
  return !!x && typeof x.id === "string" && typeof x.title === "string" && Array.isArray(x.steps) && x.steps.length > 0 && x.steps.length <= MAX_FLOW_STEPS &&
    x.steps.every((s) => !!s && typeof s === "object" && STEP_KINDS.has((s as { do?: string }).do ?? ""));
}

function readFile(file: string): Partial<LabFlowsFile> {
  if (!existsSync(file)) return {};
  try { return JSON.parse(readFileSync(file, "utf8")) as Partial<LabFlowsFile>; } catch { return {}; }
}

/**
 * The shipped flows, the company's own (qa/lab-flows.local.json) and the app's own (flows.json in its scenarios
 * folder): they add, never remove.
 */
export function loadLabFlows(root: string, scenariosDir?: string | null): LabFlowsFile {
  const mine = join(root, "qa", "lab-flows.json");
  const base = readFile(existsSync(mine) ? mine : join(GUARD_ROOT, "qa", "lab-flows.json"));
  const local = readFile(join(root, "qa", "lab-flows.local.json"));
  const app = scenariosDir ? readFile(join(scenariosDir, "flows.json")) : {};
  const extra = { flows: [...(local.flows ?? []), ...(app.flows ?? [])], keywords: [...(local.keywords ?? []), ...(app.keywords ?? [])], approvalNames: [...(local.approvalNames ?? []), ...(app.approvalNames ?? [])] };
  const flows = [...(base.flows ?? []), ...(extra.flows ?? [])].filter(validFlow).map((f) => ({ ...f, requires: f.requires ?? [], fixtures: f.fixtures ?? [] }));
  const byId = new Map(flows.map((f) => [f.id, f]));
  return {
    keywords: [...new Set([...(base.keywords ?? []), ...(extra.keywords ?? [])])],
    approvalNames: [...new Set([...(base.approvalNames ?? []), ...(extra.approvalNames ?? [])])],
    flows: [...byId.values()],
  };
}

// ---------- screen helpers ----------

const norm = (s: string): string => s.toLowerCase().replace(/\s+/g, " ").trim();

export function matchEl(e: SnapEl, m: FlowMatch): boolean {
  if (e.hidden || e.disabled) return false;
  if (m.tag && e.tag !== m.tag.toLowerCase()) return false;
  if (m.testId && e.testId !== m.testId) return false;
  if (m.ariaLabel && !norm(e.ariaLabel ?? "").includes(norm(m.ariaLabel))) return false;
  if (m.role) {
    const r = m.role.toLowerCase();
    if (r === "textbox" ? !isTextInput(e) : e.role !== r) return false;
  }
  if (m.text) {
    const label = norm(`${e.text ?? ""} ${e.ariaLabel ?? ""} ${e.name ?? ""}`);
    if (!label.includes(norm(m.text))) return false;
  }
  return true;
}

/** Exact label match first, then any control whose label contains the text. */
export function findEl(snap: Snap, m: FlowMatch): SnapEl | undefined {
  const all = snap.elements.filter((e) => matchEl(e, m));
  if (m.text) {
    const exact = all.find((e) => norm(e.text ?? e.ariaLabel ?? e.name ?? "") === norm(m.text!));
    if (exact) return exact;
  }
  return all[0];
}

/** A visible, usable control whose name says it would approve or write to an ERP. */
export function approvalControls(snap: Snap, names: string[], list: ForbiddenList): SnapEl[] {
  const approval: ForbiddenList = { ...list, names };
  return snap.elements.filter((e) => !e.hidden && !e.disabled && [e.text, e.ariaLabel, e.name, e.testId?.replace(/[-_.]+/g, " ")].some((p) => !!p && matchForbiddenText(p, approval) !== null));
}

/** The first approval control that is not in `ignore` (labels already on screen before the flow did anything). */
export function approvalControl(snap: Snap, names: string[], list: ForbiddenList, ignore: ReadonlySet<string> = new Set()): SnapEl | undefined {
  return approvalControls(snap, names, list).find((e) => !ignore.has(elLabel(e)));
}

/** How many times `text` shows in the controls' own words. */
export const countText = (snap: Snap, text: string): number => {
  const t = norm(text);
  return snap.elements.filter((e) => !e.hidden && norm(`${e.text ?? ""} ${e.ariaLabel ?? ""} ${e.name ?? ""}`).includes(t)).length;
};

// ---------- the executor ----------

export interface FlowDeps {
  bridge: Bridge;
  list: ForbiddenList;
  approvalNames: string[];
  /** Folder of the generated fixtures. */
  fixturesDir: string;
  /** The root the allowed upload folders are relative to. */
  root: string;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  signal?: AbortSignal | undefined;
  /** Puts a file in the app's file input. Absent when the app has no way to do that. */
  attachFile?: ((path: string) => Promise<{ ok: boolean; detail: string }>) | undefined;
  /** New console errors since the last look. */
  newErrors?: (() => Promise<string[]>) | undefined;
  onStep?: ((flowId: string, step: FlowStepResult) => void) | undefined;
}

const stepLabel = (s: FlowStep, i: number): string => {
  const given = (s as { label?: string }).label;
  if (given) return given;
  const m = (s as { match?: FlowMatch }).match;
  const what = s.do === "navigate" ? s.route : s.do === "wait_text" || s.do === "assert_text" ? s.text : m ? (m.text ?? m.testId ?? m.ariaLabel ?? m.role ?? "control") : "";
  return `${i + 1}. ${s.do.replace(/_/g, " ")}${what ? ` "${String(what).slice(0, 60)}"` : ""}`;
};

const withinUploadDir = (root: string, file: string, list: ForbiddenList): boolean => {
  const rel = relative(resolve(root), resolve(file)).split(sep).join("/");
  return !rel.startsWith("..") && list.allowedUploadDirs.some((d) => rel.startsWith(d.replace(/\\/g, "/")));
};

export async function runFlow(flow: LabFlow, d: FlowDeps): Promise<FlowResult> {
  const result: FlowResult = { flowId: flow.id, title: flow.title, status: "passed", steps: [] };
  let snap: Snap | null = null;
  const look = async (): Promise<Snap> => {
    const r = await d.bridge.call("ui_snapshot", {});
    if (r.isError) throw new Error(`ui_snapshot failed: ${r.text.slice(0, 160)}`);
    snap = parseSnapshot(r.raw);
    return snap;
  };
  const push = (index: number, label: string, status: FlowStepResult["status"], detail: string): FlowStepResult => {
    const s: FlowStepResult = { index, label, status, detail: detail.slice(0, 300) };
    result.steps.push(s);
    d.onStep?.(flow.id, s);
    return s;
  };
  const finish = (from: number, status: FlowResult["status"], why: string): FlowResult => {
    result.status = status;
    result.reason = why;
    for (let j = from; j < flow.steps.length; j++) push(j, stepLabel(flow.steps[j]!, j), "skipped", why);
    return result;
  };
  const fixtureText = (name: string): string | null => {
    const p = resolve(d.fixturesDir, name);
    if (!p.startsWith(resolve(d.fixturesDir) + sep) || !existsSync(p) || !statSync(p).isFile()) return null;
    return readFileSync(p, "utf8").slice(0, MAX_TYPED_CHARS);
  };
  // Every fixture a flow names must exist before it starts: a flow is not half run on a missing file.
  for (const f of flow.fixtures) {
    if (!existsSync(join(d.fixturesDir, f))) return finish(0, "blocked", `The sample file ${f} is missing. Run "Make sample files" first.`);
  }

  // Approval controls already on screen before the flow did anything are not "reached" by it.
  const baseline = new Set<string>();
  let first = true;
  for (let i = 0; i < flow.steps.length; i++) {
    if (d.signal?.aborted) throw new RunStopped("user");
    const step = flow.steps[i]!;
    const label = stepLabel(step, i);
    try {
      snap = await look();
      if (first) {
        first = false;
        for (const c of approvalControls(snap, d.approvalNames, d.list)) baseline.add(elLabel(c));
      }
      const approval = approvalControl(snap, d.approvalNames, d.list, baseline);
      if (approval && step.do !== "navigate") {
        result.approval = { label: elLabel(approval), reason: "A control that would approve or write to an ERP is on screen. REO did not press it." };
        push(i, label, "passed", `Stopped before this step: "${elLabel(approval)}" is on screen (reached approval, not approved).`);
        return finish(i + 1, "reached-approval", "Stopped at an approval that was not pressed.");
      }
      switch (step.do) {
        case "navigate": {
          const r = await d.bridge.call("ui_navigate", { url: step.route, value: step.route });
          if (r.isError) return failStep(i, label, `Could not open ${step.route}: ${r.text.slice(0, 160)}`);
          await d.sleep(150);
          push(i, label, "passed", `Opened ${step.route}`);
          break;
        }
        case "click":
        case "type": {
          const found = await waitFor(() => findEl(snap!, step.match), look, d, 5_000);
          if (!found) return failStep(i, label, `No control matches ${JSON.stringify(step.match)} on ${snap?.route || "the screen"}.`);
          if (isPassword(found)) return blockStep(i, label, "A password field is never typed into.");
          const verdict = classifyRisk(found, d.list);
          const info = { tag: found.tag, role: found.role ?? null, type: found.type ?? null, name: found.name ?? "", text: found.text ?? "", title: found.ariaLabel ?? "", testid: found.testId ?? "", submits: found.type === "submit", control: true };
          const selectorOf = (withId: boolean): string => `${found.tag}${found.type ? `[type="${found.type}"]` : ""}${withId && found.testId ? `[data-testid="${found.testId}"]` : ""}`;
          let judged = judgeActionByTier(info, selectorOf(true), d.list, { tier: 1, screenContext: snap!.route });
          // A test id such as "send-btn" trips the selector rule. The visible name decides instead, and it must
          // pass the tier 1 rules itself (the chat Send button does; "Save to SPIL Glass" never does).
          if (!judged.allowed && /selector looks like/.test(judged.reason ?? "")) {
            judged = judgeActionByTier({ ...info, testid: "" }, selectorOf(false), d.list, { tier: 1, screenContext: snap!.route });
          }
          if (!judged.allowed) return blockStep(i, label, `Not pressed: ${judged.reason}`);
          if (verdict.risk === "run-ending") return blockStep(i, label, `Not pressed: ${verdict.reason}`);
          if (step.do === "type" && !isTextInput(found)) return failStep(i, label, `"${elLabel(found)}" is not a text field.`);
          const handle = found.ref ? { ref: found.ref } : found.selector ? { selector: found.selector, target: found.selector } : null;
          if (!handle) return failStep(i, label, "The control has no ref or test id to address it by.");
          let value = "";
          if (step.do === "type") {
            value = step.value.replace(/\{\{fixture:([\w.\-]+)\}\}/g, (_m, name: string) => fixtureText(name) ?? "");
            if (!value.trim()) return blockStep(i, label, "The text to type is empty (a sample file is missing).");
          }
          const r = step.do === "click"
            ? await d.bridge.call("ui_click", { ...handle, note: label })
            : await d.bridge.call("ui_type", { ...handle, value: value.slice(0, MAX_TYPED_CHARS), text: value.slice(0, MAX_TYPED_CHARS), note: label });
          if (r.isError) return failStep(i, label, r.text.slice(0, 200) || "The app returned an error.");
          await d.sleep(150);
          push(i, label, "passed", step.do === "click" ? `Pressed "${elLabel(found)}"` : `Typed ${Math.min(value.length, MAX_TYPED_CHARS)} characters into "${elLabel(found)}"`);
          break;
        }
        case "attach": {
          const file = resolve(d.fixturesDir, step.fixture);
          if (!withinUploadDir(d.root, file, d.list)) return blockStep(i, label, `Not attached: ${step.fixture} is outside the allowed upload folders.`);
          if (!existsSync(file)) return blockStep(i, label, `The sample file ${step.fixture} is missing.`);
          if (!d.attachFile) return blockStep(i, label, "The app's QA MCP cannot put a file in a file input. Start the app with `npm run dev:qa` (debugging port) so REO can attach it, or add a dev-only ui_set_files tool to the app.");
          const r = await d.attachFile(file);
          if (!r.ok) return failStep(i, label, r.detail);
          push(i, label, "passed", r.detail);
          break;
        }
        case "wait_text":
        case "assert_text": {
          const need = step.minCount ?? 1;
          const timeout = step.do === "wait_text" ? Math.min(step.timeoutMs ?? DEFAULT_WAIT_MS, MAX_WAIT_MS) : 0;
          const got = await textReached(step.text, need, timeout, look, d);
          if (got.kind === "blocked") return blockStep(i, label, got.detail);
          if (got.kind === "no") return failStep(i, label, got.detail);
          push(i, label, "passed", got.detail);
          break;
        }
        case "assert_visible": {
          const found = findEl(snap, step.match);
          if (!found) return failStep(i, label, `No visible control matches ${JSON.stringify(step.match)}.`);
          push(i, label, "passed", `"${elLabel(found)}" is visible.`);
          break;
        }
        case "stop_at_approval": {
          push(i, label, "passed", "No approval prompt appeared, so nothing was stopped.");
          break;
        }
      }
    } catch (e) {
      if (e instanceof RunStopped) throw e;
      return failStep(i, label, (e as Error).message.slice(0, 220));
    }
  }
  const errors = await d.newErrors?.().catch(() => []) ?? [];
  if (errors.length) {
    result.status = "failed";
    result.reason = `Console errors appeared during the flow: ${errors[0]}`;
    push(flow.steps.length, "Console stayed clean", "failed", errors.slice(0, 3).join(" | "));
  }
  return result;

  function failStep(i: number, label: string, detail: string): FlowResult {
    push(i, label, "failed", detail);
    return finish(i + 1, "failed", detail);
  }
  function blockStep(i: number, label: string, detail: string): FlowResult {
    push(i, label, "blocked", detail);
    return finish(i + 1, "blocked", detail);
  }
}

async function waitFor<T>(get: () => T | undefined, look: () => Promise<Snap>, d: Pick<FlowDeps, "sleep" | "signal">, ms: number): Promise<T | undefined> {
  let waited = 0;
  for (;;) {
    const v = get();
    if (v !== undefined || waited >= ms) return v;
    if (d.signal?.aborted) throw new RunStopped("user");
    await d.sleep(500);
    waited += 500;
    await look();
  }
}

type TextOutcome = { kind: "yes" | "no" | "blocked"; detail: string };
/** The text appears (enough times) in time. Counting needs the snapshot to list the text. */
async function textReached(text: string, need: number, timeoutMs: number, look: () => Promise<Snap>, d: FlowDeps): Promise<TextOutcome> {
  let waited = 0;
  let countable = false;
  for (;;) {
    const snap = await look();
    const n = countText(snap, text);
    if (n > 0) countable = true;
    if (n >= need) return { kind: "yes", detail: `"${text}" shown ${n} time(s).` };
    if (need === 1 && d.bridge.has("ui_assert_text")) {
      const r = await d.bridge.call("ui_assert_text", { expected: text, value: text });
      if (!r.isError) return { kind: "yes", detail: `"${text}" is on the page.` };
    }
    if (waited >= timeoutMs) break;
    if (d.signal?.aborted) throw new RunStopped("user");
    const chunk = Math.min(WAIT_CHUNK_MS, timeoutMs - waited);
    if (d.bridge.has("ui_wait_for") && need === 1) {
      const t0 = d.now();
      await d.bridge.call("ui_wait_for", { text, value: text, timeoutMs: chunk });
      waited += Math.max(d.now() - t0, 1000);
    } else {
      await d.sleep(1000);
      waited += 1000;
    }
  }
  if (need > 1 && !countable) {
    return { kind: "blocked", detail: `Could not count "${text}": the app's snapshot lists controls, not plain text. A ui_page_text tool in the app would allow this check.` };
  }
  return { kind: "no", detail: `"${text}" did not appear${need > 1 ? ` ${need} times` : ""} within ${Math.round(timeoutMs / 1000)} s.` };
}

