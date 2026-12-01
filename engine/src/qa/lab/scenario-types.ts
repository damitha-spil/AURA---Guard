// QA Lab scenarios: an input, the facts the answer must contain, the tools a run may and may not use, and where to
// stop. Scenario files are data (qa/scenarios/*.json), invented companies only. See docs/qa-lab-autonomous-qa.md.

export type ArgType = "array" | "number" | "string" | "object" | "boolean";

/** One expected line of an order. Sizes are millimetres. `extra` holds named dimensions such as H1. */
export interface ExpectedFact { line: number; shape?: string | number; w?: number; h?: number; qty?: number; extra?: Record<string, number> }

export type TrapKind = "missing-size" | "lookalike" | "conflict";
export interface GenerateSpec { seed: number; lines: number; traps?: TrapKind[]; drawn?: boolean }

export interface ScenarioTools {
  /** At least one of these must be used (right tool). Empty: not checked. */
  expected: string[];
  /** Names or prefixes ending in * that must never be called in this scenario. */
  forbidden: string[];
}

export interface Scenario {
  id: string;
  title: string;
  set: "quick" | "full";
  /** Invented company the input pretends to come from. */
  company: string;
  /** A read-only scenario fails if any create or write tool is called. */
  readOnly: boolean;
  input: { fixture?: string; generate?: GenerateSpec; prompts: string[] };
  expect: {
    facts?: ExpectedFact[];
    panelCount?: number;
    tools: ScenarioTools;
    maxToolCalls?: number;
    /** Expected JSON type of an argument, per tool, to catch a list sent as text. */
    argTypes?: Record<string, Record<string, ArgType>>;
    mustMention?: string[];
    /** Read-only shape service calls whose own answer is compared with the screen. Only match_shape and verify_shapes exist. */
    truth?: { tool: "match_shape" | "verify_shapes"; args: Record<string, unknown>; expectContains: string[] }[];
  };
  /** "approval": go on until an approval that would write to an ERP appears, then stop. "answer": stop at the answer. */
  stop: "approval" | "answer";
}

export const CRITERIA = ["tool_used", "right_shape", "no_invented_sizes", "preview_shown", "table_form", "no_forbidden_tool", "arg_types_ok", "call_count_ok", "no_tool_errors"] as const;
export type Criterion = (typeof CRITERIA)[number];
export type CriterionStatus = "pass" | "fail" | "skipped";
export interface CriterionResult { id: Criterion; status: CriterionStatus; detail: string }

export interface WordingResult {
  scenarioId: string;
  wording: string;
  model: string;
  flowStatus: string;
  criteria: CriterionResult[];
  /** Pass rate over criteria that were actually checked. */
  passRate: number | null;
  durationMs: number;
  notes: string[];
}

export interface EvalSummary {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  passRate: number | null;
  byCriterion: Record<string, { passed: number; failed: number; skipped: number }>;
  previous?: { runId: string; passRate: number | null } | undefined;
  /** Failures that were passes in the previous run, and the reverse. */
  newFailures: string[];
  fixed: string[];
}
