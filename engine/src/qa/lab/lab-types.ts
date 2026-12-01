// QA Lab shared types: what REO learned about a repo, the process states, flows and the run report.
// See docs/qa-lab-autonomous-qa.md.

import type { FullQaAction, FullQaFailure, RouteCoverage } from "../full-qa-types.ts";
import type { Difference } from "./lab-restore.ts";
import type { EvalSummary, WordingResult } from "./scenario-types.ts";

// ---------- phase 1: learned system ----------

export interface LearnedDoc { path: string; title: string; headings: string[]; bytes: number; kind: "instructions" | "readme" | "handoff" | "skill" | "log" | "doc" }
export interface LearnedRule { text: string; source: string }
export interface LearnedScreen { route: string; source: string; words: string[] }
export interface LearnedDataItem { id: string; label: string }
export interface LearnedData { file: string; listKey: string; items: LearnedDataItem[] }

export type RunCommandKind = "dev" | "qa-dev";
export interface RunCommand {
  id: string;
  /** The program and its arguments. Never a shell string. */
  argv: string[];
  /** Folder to run in, relative to the repo root with forward slashes ("." is the root). */
  cwd: string;
  /** Where the command was found. */
  source: string;
  label: string;
  kind: RunCommandKind;
}
export interface RejectedCommand { text: string; source: string; reason: string }

export interface LearnedFeature {
  id: string;
  title: string;
  entryPoint: string;
  route?: string;
  navigationSteps: string[];
  expectedResult: string;
  words: string[];
  sources: string[];
  origin: "learned" | "curated";
}
export type TestIdeaKind = "screen" | "flow" | "data";
export interface TestIdea { id: string; kind: TestIdeaKind; title: string; steps: string[]; expected: string; featureId?: string; flowId?: string }
export interface FlowIdea { flowId: string; title: string; matched: string[] }

export interface LearnedSystem {
  /** 2: the understanding was added. An older cached result is read again. */
  schema: 2;
  repoKey: string;
  repoName: string;
  repoPath: string;
  commit: string;
  /** True when the working tree differs from the commit. */
  dirty: boolean;
  dirtyHash: string;
  learnedAt: string;
  counts: { trackedFiles: number; filesRead: number; docs: number; copyFiles: number };
  docs: LearnedDoc[];
  rules: LearnedRule[];
  screens: LearnedScreen[];
  bundled: LearnedData[];
  runCommands: RunCommand[];
  rejectedCommands: RejectedCommand[];
  qaMcp: { url: string; source: string } | null;
  /** Who the app is on disk: its bundle identifier (names its data folder) and process names (to see if it runs). */
  appIdentity: { identifier?: string; productName?: string; processNames: string[]; source?: string };
  understanding: Understanding;
  featureMap: LearnedFeature[];
  testIdeas: TestIdea[];
  flowIdeas: FlowIdea[];
  notes: string[];
}
export type LearnedResult = LearnedSystem & { cached: boolean };

/**
 * The short understanding written first in every run (skill "understand-repo-first"): what the app is, how to run
 * it, its rules and limits, its main features and flows. Built from the repo's own docs by fixed rules.
 */
export interface Understanding {
  whatItIs: string;
  howToRun: string;
  rulesAndLimits: string[];
  mainFeatures: string[];
  flows: string[];
  /** The docs it was built from. */
  sources: string[];
  markdown: string;
}

// ---------- phase 2: the process ----------

export type ProcessState = "starting" | "building" | "ready" | "rebuilding" | "error" | "crashed" | "stopped";
export type LineStream = "stdout" | "stderr";

export interface LabMarkers { ready: string[]; building: string[]; rebuild: string[]; error: string[]; panic: string[] }

export type ProcessEvent =
  | { kind: "line"; seq: number; stream: LineStream; text: string }
  | { kind: "state"; state: ProcessState; reason: string; at: number }
  | { kind: "exit"; code: number | null; signal: string | null };

export interface ProcessFinding { seq: number; kind: "error" | "panic" | "crash"; text: string }

// ---------- phase 4: flows ----------

export interface FlowMatch { text?: string; testId?: string; ariaLabel?: string; role?: string; tag?: string }
export type FlowStep =
  | { do: "navigate"; route: string }
  | { do: "click"; match: FlowMatch; label?: string }
  | { do: "type"; match: FlowMatch; value: string; label?: string }
  | { do: "attach"; match?: FlowMatch; fixture: string; label?: string }
  /** minCount: the text must appear this many times (a typed message already shows once). */
  | { do: "wait_text"; text: string; minCount?: number; timeoutMs?: number }
  | { do: "assert_text"; text: string; minCount?: number; label?: string }
  | { do: "assert_visible"; match: FlowMatch; label?: string }
  | { do: "stop_at_approval"; label?: string };

export interface LabFlow { id: string; title: string; requires: string[]; fixtures: string[]; steps: FlowStep[] }
export interface LabFlowsFile { keywords: string[]; /** Control names that mean "this would approve or write to an ERP": a flow stops when one is on screen. */ approvalNames: string[]; flows: LabFlow[] }

export type FlowStepStatus = "passed" | "failed" | "blocked" | "skipped";
export interface FlowStepResult { index: number; label: string; status: FlowStepStatus; detail: string }
export type FlowStatus = "passed" | "failed" | "blocked" | "reached-approval";
export interface FlowResult {
  flowId: string;
  title: string;
  status: FlowStatus;
  steps: FlowStepResult[];
  /** Set when the flow stopped at an approval: what was on screen and that it was not pressed. */
  approval?: { label: string; reason: string };
  reason?: string;
}

// ---------- phase 5: the report ----------

export type LabVerdict = "passed" | "failed" | "incomplete" | "blocked" | "cancelled";
export type LabPhaseId = "learn" | "protect" | "start" | "connect" | "screens" | "flows" | "scenarios" | "restore" | "report";
export interface LabPhase { id: LabPhaseId; title: string; status: "passed" | "failed" | "skipped" | "blocked"; reason?: string; durationMs: number; notes?: string[] }

export interface ScreenResult {
  route: string;
  title: string;
  visited: boolean;
  found: number;
  used: number;
  failures: number;
  consoleErrors: string[];
  /** Words learned from the repo's copy files that were seen / not seen on the screen. */
  wordsSeen: string[];
  wordsMissing: string[];
  notPressed: { label: string; reason: string }[];
  picture?: string;
}

export interface NotCovered { what: string; why: string }

export interface LabReport {
  runId: string;
  repoName: string;
  commit: string;
  dirty: boolean;
  /** What REO understood about the repo before testing it (see Understanding). */
  understanding: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  verdict: LabVerdict;
  notice: string;
  command: { argv: string[]; cwd: string; source: string } | null;
  attached: boolean;
  phases: LabPhase[];
  process: { timeline: { state: ProcessState; reason: string; at: number }[]; findings: ProcessFinding[]; lines: number; exit: { code: number | null; signal: string | null } | null };
  screens: ScreenResult[];
  flows: FlowResult[];
  actions: FullQaAction[];
  failures: FullQaFailure[];
  routes: RouteCoverage[];
  consoleErrors: string[];
  screenshots: string[];
  bundledSeen: { file: string; seen: number; total: number; missing: string[] }[];
  notCovered: NotCovered[];
  defectIds: string[];
  cancelled: boolean;
  /** Scenario wordings scored against ground truth, and the pass rate against the previous run. */
  scenarios: { results: WordingResult[]; summary: EvalSummary | null };
  /** Whether the app's data was put back and checked. null: nothing was protected (and why, in phases). */
  restore: { ok: boolean; summary: string; differences: Difference[]; folders: string[] } | null;
  /** Side effects a file copy cannot undo. */
  residue: string[];
}

export type LabEvent =
  | { kind: "start"; runId: string; repoName: string; notice: string; phases: { id: LabPhaseId; title: string }[] }
  | { kind: "phase"; phase: LabPhase; state: "running" | "done" }
  | { kind: "line"; seq: number; stream: LineStream; text: string }
  | { kind: "state"; state: ProcessState; reason: string }
  | { kind: "action"; action: FullQaAction }
  | { kind: "screen"; screen: ScreenResult }
  | { kind: "flow"; flow: FlowResult }
  | { kind: "scenario"; result: WordingResult }
  | { kind: "waiting"; message: string | null }
  | { kind: "done"; report: LabReport };

export const LAB_NOTICE =
  "The QA Lab runs this repo's development command on this PC and tests the app it starts. It presses only ordinary controls, never anything that saves, sends, approves or deletes, and it stops at any approval. Sample data only.";
