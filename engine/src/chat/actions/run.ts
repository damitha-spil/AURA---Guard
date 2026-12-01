// Chat actions, step 3: do it. `describeGate` says exactly what will happen (the words confirmGate shows); `runAction`
// does it and returns a card with the result. The features are the same code the QA Lab panel, the pull request pages,
// the defects page and the Health page already use. Nothing here is reachable by a model: only REO's planner (plan.ts) or
// a confirmed proposal calls it.

import { existsSync } from "node:fs";
import { basename, isAbsolute, resolve } from "node:path";
import type { HeavyLock } from "../commands.ts";
import { listProductionDefects } from "../../defects/store.ts";
import type { HealthToolsDeps } from "../../health/tools.ts";
import { checkTools } from "../../health/tools.ts";
import type { DeterministicSummary } from "../../prs/explain.ts";
import type { PrDiff } from "../../prs/pr-diff.ts";
import type { PullList } from "../../prs/pulls.ts";
import { learnRepo } from "../../qa/lab/lab-learn.ts";
import { getLabReport, listLabRuns } from "../../qa/lab/lab-report.ts";
import { backupMissing, listPendingRestores, restoreRun } from "../../qa/lab/lab-restore.ts";
import { isLabRunning, runQaLab } from "../../qa/lab/lab-run.ts";
import type { LabDeps } from "../../qa/lab/lab-run.ts";
import { setActiveLabStop, stopActiveLab } from "../../qa/lab/lab-stop.ts";
import { findScenariosDir, loadScenarios } from "../../qa/lab/scenario-library.ts";
import type { LabEvent, LabReport } from "../../qa/lab/lab-types.ts";
import { loadVault } from "../../vault/load.ts";
import { listTodos, setTodos } from "../todos.ts";
import type { CardFact, CardRow, ChatCard } from "./chat-card.ts";
import { MAX_CARD_ROWS, clip } from "./chat-card.ts";
import { getAction } from "./catalogue.ts";
import { prepareToolCall, runToolCall } from "./tool-host.ts";
import type { ToolSettings } from "./tool-settings.ts";
import type { ToolCtx } from "./tool-types.ts";
import type { Inputs } from "./plan.ts";
import type { GuardConfig } from "../../types.ts";

export interface PullsPort {
  list: () => Promise<PullList>;
  explain: (repoId: string, number: number) => Promise<{ summary: DeterministicSummary }>;
  diff: (repoId: string, number: number) => Promise<PrDiff>;
}

export interface ActionContext {
  cfg: GuardConfig;
  settings: ToolSettings;
  chatId: string | null;
  lock: HeavyLock;
  labDeps?: LabDeps | undefined;
  healthDeps?: HealthToolsDeps | undefined;
  pulls?: PullsPort | undefined;
  signal?: AbortSignal | undefined;
  /** A live card snapshot (progress). */
  emit?: ((card: ChatCard) => void) | undefined;
  /** Builds the tool context (the person has confirmed when `confirmed` is true). */
  toolCtx: (confirmed: boolean) => ToolCtx;
}

export interface ActionResult { ok: boolean; text: string; card?: ChatCard; error?: boolean }

export interface GateText { what: string; where: string; sends: unknown }

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const SET = (v: unknown): "quick" | "full" | undefined => (v === "quick" || v === "full" ? v : undefined);

/** The repo folder for chat inputs: a registered repo, or an absolute path the person typed. */
export function repoFolder(cfg: GuardConfig, inputs: Inputs): { path: string; name: string } | { error: string } {
  const id = str(inputs["repoId"]);
  if (id) {
    const r = cfg.repos.find((x) => x.id === id);
    return r ? { path: r.path, name: r.id } : { error: "There is no such repository in REO's settings." };
  }
  const p = str(inputs["repoPath"]);
  if (p && isAbsolute(p)) return { path: resolve(p), name: basename(p) };
  return { error: "Tell me which repo to use." };
}

// ---------- what will happen (the confirmation text) ----------

export async function describeGate(id: string, inputs: Inputs, c: ActionContext): Promise<GateText | { refused: string } | null> {
  const a = getAction(id);
  if (!a || !a.confirm) return null;
  if (id === "lab.run" || id === "scenarios.run") {
    const f = repoFolder(c.cfg, inputs);
    if ("error" in f) return { refused: f.error };
    let shown: { argv: string[]; cwd: string } | undefined;
    let understood: { whatItIs: string; limits: string[] } | undefined;
    try {
      const learned = await (c.labDeps?.learn ?? learnRepo)(c.cfg, f.path);
      const picked = learned.runCommands[0];
      shown = picked ? { argv: picked.argv, cwd: picked.cwd } : undefined;
      understood = { whatItIs: learned.understanding.whatItIs, limits: learned.understanding.rulesAndLimits.slice(0, 4) };
    } catch (e) {
      return { refused: e instanceof Error ? e.message.split("\n")[0]! : "Could not read that repository." };
    }
    if (!shown) return { refused: "No run command was found in that repo. Add one in the QA Lab." };
    const set = SET(inputs["set"]);
    return {
      what: "Stop anything already running from this repo, run this development command on this PC, then test the app it starts",
      where: `${shown.argv.join(" ")} in ${f.path}`,
      sends: { command: shown, stopsFirst: "programs started from this repo folder (for example cargo tauri dev and the app it built); never REO", understoodFirst: understood, safeMode: "only ordinary controls are pressed; every approval stops the run", dataProtection: "the app's data folder is copied before and restored after", ...(set ? { scenarios: set } : {}) },
    };
  }
  if (id === "lab.restore") {
    const pending = listPendingRestores(c.cfg.dataDir)[0];
    if (!pending) return { refused: "There is nothing to restore." };
    if (isLabRunning()) return { refused: "A QA Lab run is going. Stop it first." };
    if (backupMissing(pending)) return { refused: "The copy of the app's data for that run is gone, so it cannot be restored." };
    return { what: "Put the app's data back to how it was before the QA run", where: pending.targets.map((t) => t.id).join(", "), sends: { runId: pending.runId, folders: pending.targets.map((t) => t.id), note: "Files created by the run are deleted and changed files are replaced. The app must be closed." } };
  }
  if (id === "fullqa.run") {
    return { what: "Click through every control of the running app, including controls that may save or send, in all test layers", where: `the app named "${str(inputs["app"])}", through its connected QA server`, sends: { app: str(inputs["app"]), note: "Full QA presses risky controls on purpose (docs/adr/002-full-qa-real-clicks.md). Use a test copy of the app." } };
  }
  if (id === "tool.run") {
    const p = await prepareToolCall(str(inputs["tool"]), (inputs["args"] ?? {}) as Inputs, c.toolCtx(false));
    if (!p.ok) return { refused: p.refused };
    if (!p.needsConfirm) return null;
    const pv = p.preview;
    return { what: pv?.what ?? p.tool.description, where: pv?.where ?? "this PC", sends: { ...(pv?.diff ? { diff: pv.diff } : {}), ...(typeof pv?.sends === "object" && pv.sends ? (pv.sends as object) : { details: pv?.sends }) } };
  }
  return null;
}

// ---------- the QA Lab ----------

const verdictTone = (v: string): CardFact["tone"] => (v === "passed" ? "good" : v === "failed" || v === "blocked" ? "bad" : "warn");

function labCard(rep: LabReport, f: { name: string }): ChatCard {
  const s = rep.scenarios.summary;
  const facts: CardFact[] = [
    { label: "Verdict", value: rep.verdict, tone: verdictTone(rep.verdict) },
    { label: "Screens", value: `${rep.screens.filter((x) => x.visited).length} of ${rep.screens.length} visited` },
    { label: "Flows", value: `${rep.flows.filter((x) => x.status === "passed").length} of ${rep.flows.length} passed` },
    { label: "Failures", value: String(rep.failures.length), tone: rep.failures.length ? "bad" : "good" },
  ];
  if (s && s.passRate !== null) facts.push({ label: "Scenario pass rate", value: `${Math.round(s.passRate * 100)}%${s.previous?.passRate != null ? ` (before: ${Math.round(s.previous.passRate * 100)}%)` : ""}`, tone: s.failed ? "warn" : "good" });
  facts.push({ label: "App data", value: rep.restore ? (rep.restore.ok ? "put back and checked" : "NOT fully put back") : "not protected", tone: rep.restore ? (rep.restore.ok ? "good" : "bad") : "warn" });
  const rows: CardRow[] = [
    ...rep.failures.slice(0, 5).map((x): CardRow => ({ text: clip(`${x.title}: ${x.actual}`), detail: x.route, tone: "bad" })),
    ...rep.notCovered.slice(0, 4).map((n): CardRow => ({ text: `Not covered: ${n.what}`, detail: n.why, tone: "muted" })),
  ];
  const next: string[] = [];
  if (rep.restore && !rep.restore.ok) next.push("Say \"restore the app data\" to try putting the data back.");
  if (rep.failures.length) next.push("Open the full report to see each failure and its screenshot.");
  if (!rep.scenarios.summary) next.push("Ask me to run the quick scenarios on this repo.");
  return {
    kind: "lab-report", title: `QA Lab: ${f.name}`, status: rep.verdict === "passed" ? "done" : rep.verdict === "cancelled" ? "stopped" : "failed",
    summary: rep.notice, facts, rows, links: [{ label: "Open the full report", view: "qa" }], next,
    explain: rep.verdict === "passed" ? "The run finished and nothing it pressed failed." : rep.verdict === "incomplete" ? "The run finished, but some parts could not be checked. The list says which." : rep.verdict === "cancelled" ? "You stopped the run. The app's data was still put back." : rep.verdict === "blocked" ? `The run could not start: ${rep.phases.find((p) => p.status === "blocked")?.reason ?? "the reason is in the report."}` : "The run found problems. The failures are listed.",
  };
}

async function runLabAction(id: string, inputs: Inputs, c: ActionContext): Promise<ActionResult> {
  const f = repoFolder(c.cfg, inputs);
  if ("error" in f) return { ok: false, text: f.error, error: true };
  if (!existsSync(f.path)) return { ok: false, text: "That folder does not exist on this computer.", error: true };
  if (!c.lock.tryAcquire("qa-lab")) return { ok: false, text: `${c.lock.running ?? "Another heavy job"} is still running. Wait for it to finish, then ask again.`, error: true };
  const ctrl = new AbortController();
  const outer = c.signal;
  const onOuter = (): void => ctrl.abort();
  outer?.addEventListener("abort", onOuter, { once: true });
  setActiveLabStop(ctrl);
  let total = 0;
  let done = 0;
  let label = "Starting";
  const counts = { screens: 0, flows: 0, scenarios: 0, actions: 0 };
  const live = (): ChatCard => ({
    kind: "lab-run", title: `QA Lab on ${f.name}`, status: "running", progress: { done, total: Math.max(total, 1), label },
    facts: [{ label: "Screens", value: String(counts.screens) }, { label: "Flows", value: String(counts.flows) }, { label: "Scenario answers", value: String(counts.scenarios) }, { label: "Controls used", value: String(counts.actions) }],
    stoppable: { kind: "lab" }, links: [{ label: "Open the QA Lab", view: "qa" }],
  });
  const onProgress = (e: LabEvent): void => {
    if (e.kind === "start") total = e.phases.length;
    else if (e.kind === "phase") { label = e.phase.title; if (e.state === "done") done++; }
    else if (e.kind === "screen") counts.screens++;
    else if (e.kind === "flow") counts.flows++;
    else if (e.kind === "scenario") counts.scenarios++;
    else if (e.kind === "action") counts.actions++;
    else return;
    c.emit?.(live());
  };
  c.emit?.(live());
  try {
    const set = SET(inputs["set"]);
    const rep = await runQaLab(c.cfg, {
      repoPath: f.path, startApp: true, stopRunning: true, signal: ctrl.signal, onProgress,
      ...(id === "scenarios.run" ? { flowIds: [] as string[] } : {}), ...(set ? { set } : {}),
    }, c.labDeps ?? {});
    const card = labCard(rep, f);
    return { ok: rep.verdict === "passed" || rep.verdict === "incomplete", text: `${card.explain} Verdict: ${rep.verdict}. ${rep.failures.length} failure${rep.failures.length === 1 ? "" : "s"}.`, card };
  } catch (e) {
    return { ok: false, text: `The QA Lab could not finish: ${e instanceof Error ? e.message.split("\n")[0] : "unknown error"}`, error: true };
  } finally {
    setActiveLabStop(null);
    outer?.removeEventListener("abort", onOuter);
    c.lock.release();
  }
}

// ---------- the rest ----------

const SEVERITY = ["critical", "high", "medium", "low"];

export async function runAction(id: string, inputs: Inputs, c: ActionContext, o: { confirmed?: boolean } = {}): Promise<ActionResult> {
  switch (id) {
    case "lab.learn": {
      const f = repoFolder(c.cfg, inputs);
      if ("error" in f) return { ok: false, text: f.error, error: true };
      try {
        const l = await (c.labDeps?.learn ?? learnRepo)(c.cfg, f.path);
        const u = l.understanding;
        const card: ChatCard = {
          kind: "lab-learn", title: `What I learned about ${l.repoName}`, status: "done", summary: u.whatItIs,
          facts: [{ label: "Docs read", value: String(l.counts.docs) }, { label: "Screens found", value: String(l.screens.length) }, { label: "Run commands", value: String(l.runCommands.length), tone: l.runCommands.length ? "good" : "warn" }, { label: "Cached", value: l.cached ? "yes" : "no, read just now" }],
          rows: [...u.rulesAndLimits.slice(0, 4).map((t): CardRow => ({ text: clip(t), detail: "rule or limit" })), ...u.mainFeatures.slice(0, 5).map((t): CardRow => ({ text: clip(t), detail: "feature" }))],
          links: [{ label: "Open the QA Lab", view: "qa" }], explain: `I read the repo's own docs and files. Nothing was run. ${u.howToRun}`, next: ["Say \"run the lab on " + l.repoName + "\" when you want me to test it."],
        };
        return { ok: true, text: `I read ${l.repoName}. ${u.whatItIs}`, card };
      } catch (e) { return { ok: false, text: e instanceof Error ? e.message.split("\n")[0]! : "I could not read that repository.", error: true }; }
    }
    case "lab.run":
    case "scenarios.run": return runLabAction(id, inputs, c);
    case "lab.stop": {
      const stopped = stopActiveLab();
      return { ok: true, text: stopped ? "Asked the QA Lab to stop. It will put the app's data back before it ends." : "No QA Lab run is going.", card: { kind: "info", title: "QA Lab", status: "info", summary: stopped ? "Stopping. The app's data is put back first." : "Nothing to stop." } };
    }
    case "lab.report": {
      const latest = listLabRuns(c.cfg.dataDir)[0];
      const rep = latest ? getLabReport(c.cfg.dataDir, latest.runId) : null;
      if (!rep) return { ok: true, text: "There is no QA Lab report yet. Ask me to run the lab on a repo first.", card: { kind: "info", title: "QA Lab report", status: "info", summary: "No runs yet.", links: [{ label: "Open the QA Lab", view: "qa" }] } };
      const card = labCard(rep, { name: rep.repoName });
      return { ok: true, text: `The last run on ${rep.repoName} was ${rep.verdict}, with ${rep.failures.length} failure${rep.failures.length === 1 ? "" : "s"}.`, card };
    }
    case "lab.restore": {
      const pending = listPendingRestores(c.cfg.dataDir)[0];
      if (!pending) return { ok: true, text: "There is nothing to restore." };
      const r = await restoreRun(c.cfg.dataDir, pending);
      return { ok: r.ok, text: r.ok ? "The app's data is back as it was, and I checked it." : `I could not put everything back: ${r.summary}`, card: { kind: "restore", title: "Put the app's data back", status: r.ok ? "done" : "failed", summary: r.summary, facts: [{ label: "Files put back", value: String(r.restoredFiles) }, { label: "Files removed", value: String(r.deletedFiles) }, { label: "Differences", value: String(r.differences.length), tone: r.differences.length ? "bad" : "good" }] } };
    }
    case "scenarios.list": {
      const f = repoFolder(c.cfg, inputs);
      if ("error" in f) return { ok: false, text: f.error, error: true };
      const dir = findScenariosDir(f.path);
      const l = loadScenarios(dir);
      if (!dir) return { ok: true, text: `${f.name} has no scenarios folder yet.`, card: { kind: "scenarios", title: `Scenarios of ${f.name}`, status: "info", summary: "No scenarios folder. A repo keeps its own scenarios in a folder named <NAME>-scenarios." } };
      const card: ChatCard = {
        kind: "scenarios", title: `Scenarios of ${f.name}`, status: "done", summary: `${l.scenarios.length} scenario${l.scenarios.length === 1 ? "" : "s"}.`,
        facts: [{ label: "Quick set", value: String(l.scenarios.filter((s) => s.set === "quick").length) }, { label: "Full set", value: String(l.scenarios.length) }, { label: "Problems", value: String(l.problems.length), tone: l.problems.length ? "warn" : "good" }],
        rows: l.scenarios.slice(0, MAX_CARD_ROWS).map((s): CardRow => ({ text: s.title, detail: `${s.set} · ${s.input.prompts.length} wording${s.input.prompts.length === 1 ? "" : "s"}${s.readOnly ? " · read only" : ""}` })),
        links: [{ label: "Open the QA Lab", view: "qa" }], next: ["Say \"run the quick scenarios on " + f.name + "\" to score them."],
      };
      return { ok: true, text: card.summary ?? "", card };
    }
    case "scenarios.rates": {
      const withScen = listLabRuns(c.cfg.dataDir).map((r) => getLabReport(c.cfg.dataDir, r.runId)).find((r): r is LabReport => !!r && !!r.scenarios.summary);
      const s = withScen?.scenarios.summary;
      if (!withScen || !s) return { ok: true, text: "No scenario run has been scored yet.", card: { kind: "info", title: "Scenario pass rates", status: "info", summary: "Run the scenarios first.", links: [{ label: "Open the QA Lab", view: "qa" }] } };
      const pct = (n: number | null | undefined): string => (n == null ? "none" : `${Math.round(n * 100)}%`);
      const card: ChatCard = {
        kind: "scenarios", title: `Pass rates: ${withScen.repoName}`, status: s.failed ? "failed" : "done",
        facts: [{ label: "Pass rate", value: pct(s.passRate), tone: s.failed ? "warn" : "good" }, { label: "Last run before", value: pct(s.previous?.passRate) }, { label: "New failures", value: String(s.newFailures.length), tone: s.newFailures.length ? "bad" : "good" }, { label: "Fixed", value: String(s.fixed.length), tone: s.fixed.length ? "good" : undefined }],
        rows: Object.entries(s.byCriterion).slice(0, 12).map(([k, v]): CardRow => ({ text: k.replace(/_/g, " "), detail: `${v.passed} passed, ${v.failed} failed, ${v.skipped} skipped`, tone: v.failed ? "bad" : "good" })),
        links: [{ label: "Open the full report", view: "qa" }],
        explain: s.previous ? `The pass rate is ${pct(s.passRate)}; the run before had ${pct(s.previous.passRate)}.` : `The pass rate is ${pct(s.passRate)}. There is no earlier run to compare with.`,
      };
      return { ok: true, text: card.explain ?? "", card };
    }
    case "pr.list": {
      if (!c.pulls) return { ok: false, text: "Pull requests are not available here.", error: true };
      const l = await c.pulls.list();
      const open = l.pulls.filter((p) => p.state === "open");
      const failed = l.sources.filter((x) => !x.ok);
      const card: ChatCard = {
        kind: "prs", title: "Open pull requests", status: "done", summary: `${open.length} open.`,
        rows: open.slice(0, 15).map((p): CardRow => ({ text: `${p.repoId} #${p.number}: ${clip(p.title, 120)}`, detail: `${p.author} · ${p.sourceBranch} to ${p.targetBranch}${p.draft ? " · draft" : ""}` })),
        links: [{ label: "Open Pull requests", view: "pulls" }],
        ...(failed.length ? { explain: `${failed.length} repo${failed.length === 1 ? "" : "s"} could not be read: ${failed.map((x) => `${x.repoId} (${x.error})`).join("; ")}` } : {}),
        next: open.length ? ["Say \"explain PR " + open[0]!.number + "\" for a summary."] : [],
      };
      return { ok: true, text: open.length ? `There ${open.length === 1 ? "is 1 open pull request" : `are ${open.length} open pull requests`}.` : "There are no open pull requests.", card };
    }
    case "pr.explain": {
      if (!c.pulls) return { ok: false, text: "Pull requests are not available here.", error: true };
      const f = repoFolder(c.cfg, inputs);
      if ("error" in f) return { ok: false, text: f.error, error: true };
      try {
        const r = await c.pulls.explain(f.name, Number(inputs["number"]));
        const s = r.summary;
        const card: ChatCard = {
          kind: "pr", title: `PR ${String(inputs["number"])} in ${f.name}`, status: "done", summary: s.summaryText,
          facts: [{ label: "Files", value: String(s.filesCount) }, { label: "Added", value: `+${s.additions}`, tone: "good" }, { label: "Removed", value: `-${s.deletions}`, tone: "bad" }],
          rows: [...s.areas.slice(0, 6).map((a): CardRow => ({ text: a.area, detail: `${a.files} files, +${a.additions}/-${a.deletions}` })), ...s.commits.slice(0, 5).map((t): CardRow => ({ text: t, detail: "commit", tone: "muted" }))],
          links: [{ label: "Open the pull request", view: "pulls" }], explain: "This is a plain summary from the files and commits. No model read the code.", next: ["Open the pull request for the full diff and the AI explanation (it asks first)."],
        };
        return { ok: true, text: s.summaryText, card };
      } catch (e) { return { ok: false, text: `I could not read that pull request: ${e instanceof Error ? e.message.split("\n")[0] : "unknown error"}`, error: true }; }
    }
    case "pr.diff": {
      if (!c.pulls) return { ok: false, text: "Pull requests are not available here.", error: true };
      const f = repoFolder(c.cfg, inputs);
      if ("error" in f) return { ok: false, text: f.error, error: true };
      try {
        const d = await c.pulls.diff(f.name, Number(inputs["number"]));
        const card: ChatCard = {
          kind: "pr", title: `Changes in PR ${String(inputs["number"])}`, status: "done", summary: d.sourceNote,
          facts: [{ label: "Files", value: String(d.totalFiles ?? d.files.length) }, { label: "Added", value: `+${d.additions}`, tone: "good" }, { label: "Removed", value: `-${d.deletions}`, tone: "bad" }],
          rows: d.files.slice(0, MAX_CARD_ROWS).map((x): CardRow => ({ text: x.path, detail: `${x.status} · +${x.additions ?? "?"}/-${x.deletions ?? "?"}` })),
          links: [{ label: "Open the pull request", view: "pulls" }], ...(d.truncated || d.omittedReason ? { explain: d.omittedReason ?? "The list is cut short." } : {}),
        };
        return { ok: true, text: `${d.files.length} file${d.files.length === 1 ? "" : "s"} changed, +${d.additions} and -${d.deletions} lines.`, card };
      } catch (e) { return { ok: false, text: `I could not read that diff: ${e instanceof Error ? e.message.split("\n")[0] : "unknown error"}`, error: true }; }
    }
    case "defects.list": {
      const all = listProductionDefects(c.cfg.dataDir).filter((d) => d.status === "open" || d.status === "triaged" || d.status === "notified");
      all.sort((a, b) => SEVERITY.indexOf(a.severity) - SEVERITY.indexOf(b.severity));
      const card: ChatCard = {
        kind: "defects", title: "Open defects", status: "done", summary: all.length ? `${all.length} open.` : "No open defects.",
        facts: SEVERITY.map((s): CardFact => ({ label: s, value: String(all.filter((d) => d.severity === s).length), tone: s === "critical" || s === "high" ? (all.some((d) => d.severity === s) ? "bad" : undefined) : undefined })),
        rows: all.slice(0, 15).map((d): CardRow => ({ text: clip(d.title, 140), detail: `${d.severity} · ${d.appName}${d.fileRef ? ` · ${d.fileRef}` : ""}`, tone: d.severity === "critical" || d.severity === "high" ? "bad" : "warn" })),
        links: [{ label: "Open Defects", view: "defects" }],
      };
      return { ok: true, text: all.length ? `There ${all.length === 1 ? "is 1 open defect" : `are ${all.length} open defects`}.` : "There are no open defects.", card };
    }
    case "tasks.list": {
      const t = c.chatId ? listTodos(c.cfg.dataDir, c.chatId) : [];
      return { ok: true, text: t.length ? `${t.filter((x) => !x.done).length} of ${t.length} tasks are open.` : "This chat has no tasks.", card: { kind: "tasks", title: "Tasks in this chat", status: "done", rows: t.map((x): CardRow => ({ text: x.text, detail: x.done ? "done" : "open", tone: x.done ? "good" : undefined })), links: [{ label: "Open Follow-ups", view: "followups" }] } };
    }
    case "tasks.add": {
      if (!c.chatId) return { ok: false, text: "There is no chat to keep a task in.", error: true };
      const cur = listTodos(c.cfg.dataDir, c.chatId);
      const r = setTodos(c.cfg.dataDir, c.chatId, [...cur, { text: str(inputs["text"]), done: false }]);
      return r.ok ? { ok: true, text: `Added: "${str(inputs["text"])}". You now have ${r.items.length} task${r.items.length === 1 ? "" : "s"}.`, card: { kind: "tasks", title: "Task added", status: "done", rows: r.items.map((x): CardRow => ({ text: x.text, detail: x.done ? "done" : "open" })) } } : { ok: false, text: r.error, error: true };
    }
    case "notes.list": {
      const notes = loadVault(c.cfg.vaultDir).notes.filter((n) => n.meta.status === "proposed");
      return { ok: true, text: notes.length ? `${notes.length} note${notes.length === 1 ? "" : "s"} wait${notes.length === 1 ? "s" : ""} for your approval.` : "No notes are waiting for approval.", card: { kind: "notes", title: "Notes waiting for you", status: "done", rows: notes.slice(0, 15).map((n): CardRow => ({ text: clip(n.meta.title ?? n.file, 120), detail: n.meta.type })), links: [{ label: "Open the Inbox", view: "activity" }], explain: "Only you can make a note active." } };
    }
    case "health.check": {
      const r = await checkTools(c.cfg, c.healthDeps ?? {});
      const miss = r.tools.filter((t) => t.state !== "installed");
      const card: ChatCard = {
        kind: "health", title: "Tools check", status: r.missingRequired.length ? "failed" : "done", summary: miss.length ? `${miss.length} tool${miss.length === 1 ? "" : "s"} missing or out of date.` : "All good.",
        facts: [{ label: "Installed", value: String(r.tools.length - miss.length), tone: "good" }, { label: "Missing", value: String(miss.length), tone: miss.length ? "warn" : "good" }, { label: "Required missing", value: String(r.missingRequired.length), tone: r.missingRequired.length ? "bad" : "good" }],
        rows: miss.slice(0, 12).map((t): CardRow => ({ text: t.tool, detail: `${t.state}${t.required ? " · required" : ""} · ${t.fix}`, tone: t.required ? "bad" : "warn" })),
        links: [{ label: "Open Health", view: "health" }], next: miss.length ? ["Open Health and press Set up. I never install from chat."] : [],
      };
      return { ok: true, text: card.summary ?? "", card };
    }
    case "health.setup":
      return { ok: true, text: "Installing is done from your click in the Health page, never from chat. Open it and press Set up.", card: { kind: "info", title: "Set up missing tools", status: "info", summary: "Open Health and press Set up.", links: [{ label: "Open Health", view: "health" }] } };
    case "tool.run": {
      const r = await runToolCall(str(inputs["tool"]), (inputs["args"] ?? {}) as Inputs, { ...c.toolCtx(o.confirmed === true), signal: c.signal, onProgress: c.emit });
      return { ok: r.ok, text: r.text, ...(r.card ? { card: r.card } : {}), ...(r.ok ? {} : { error: true }) };
    }
    default:
      return { ok: false, text: "I do not know how to do that from the chat yet.", error: true };
  }
}
