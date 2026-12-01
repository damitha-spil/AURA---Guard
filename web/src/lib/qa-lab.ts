// QA Lab panel state: built live from the engine's NDJSON events, or from a saved report.

export type LabStatus = "passed" | "failed" | "skipped" | "blocked";
export interface LabPhase { id: string; title: string; status: LabStatus; reason?: string; durationMs: number; notes?: string[] }
export interface LabLine { seq: number; stream: "stdout" | "stderr"; text: string }
export interface LabStep { index: number; label: string; status: string; detail: string }
export interface LabFlow { flowId: string; title: string; status: string; steps: LabStep[]; reason?: string; approval?: { label: string; reason: string } }
export interface LabScreen { route: string; title: string; visited: boolean; found: number; used: number; failures: number; consoleErrors: string[]; wordsSeen: string[]; wordsMissing: string[]; notPressed: { label: string; reason: string }[] }
export interface LabCriterion { id: string; status: "pass" | "fail" | "skipped"; detail: string }
export interface LabWording { scenarioId: string; wording: string; model: string; flowStatus: string; criteria: LabCriterion[]; passRate: number | null; notes: string[] }
export interface LabEval { total: number; passed: number; failed: number; skipped: number; passRate: number | null; previous?: { runId: string; passRate: number | null }; newFailures: string[]; fixed: string[] }
export interface LabFailure { id: string; title: string; expected: string; actual: string; severity: string; screenshot?: string }
export interface LabReport {
  runId: string; repoName: string; commit: string; dirty: boolean; understanding?: string; durationMs: number; verdict: string; notice: string; attached: boolean;
  command: { argv: string[]; cwd: string; source: string } | null;
  phases: LabPhase[];
  process: { timeline: { state: string; reason: string; at: number }[]; findings: { kind: string; text: string }[]; lines: number; exit: { code: number | null } | null };
  screens: LabScreen[]; flows: LabFlow[]; failures: LabFailure[]; consoleErrors: string[]; screenshots: string[];
  bundledSeen: { file: string; seen: number; total: number; missing: string[] }[];
  notCovered: { what: string; why: string }[];
  scenarios: { results: LabWording[]; summary: LabEval | null };
  restore: { ok: boolean; summary: string; differences: { target: string; path: string; kind: string }[]; folders: string[] } | null;
  residue: string[];
}
export interface LabView {
  runId: string; repoName: string; notice: string;
  plan: { id: string; title: string }[];
  phases: LabPhase[]; running: string | null;
  lines: LabLine[]; state: string; waiting: string | null;
  screens: LabScreen[]; flows: LabFlow[]; scenarios: LabWording[];
  report?: LabReport;
}

export const MAX_LIVE_LINES = 1500;
export const emptyLabView = (): LabView => ({ runId: "", repoName: "", notice: "", plan: [], phases: [], running: null, lines: [], state: "", waiting: null, screens: [], flows: [], scenarios: [] });

export const labViewFromReport = (r: LabReport): LabView => ({
  runId: r.runId, repoName: r.repoName, notice: r.notice, plan: r.phases.map((p) => ({ id: p.id, title: p.title })), phases: r.phases, running: null, lines: [], state: "", waiting: null,
  screens: r.screens, flows: r.flows, scenarios: r.scenarios.results, report: r,
});

export function applyLabEvent(v: LabView, ev: Record<string, unknown>): LabView {
  switch (ev["kind"]) {
    case "start": return { ...emptyLabView(), runId: String(ev["runId"] ?? ""), repoName: String(ev["repoName"] ?? ""), notice: String(ev["notice"] ?? ""), plan: (ev["phases"] as LabView["plan"]) ?? [] };
    case "phase": {
      const p = ev["phase"] as LabPhase;
      if (ev["state"] === "running") return { ...v, running: p.id };
      return { ...v, running: v.running === p.id ? null : v.running, phases: [...v.phases.filter((x) => x.id !== p.id), p] };
    }
    case "line": {
      const line: LabLine = { seq: Number(ev["seq"]), stream: ev["stream"] === "stderr" ? "stderr" : "stdout", text: String(ev["text"] ?? "") };
      return { ...v, lines: [...v.lines, line].slice(-MAX_LIVE_LINES) };
    }
    case "state": return { ...v, state: String(ev["state"] ?? "") };
    case "screen": { const s = ev["screen"] as LabScreen; return { ...v, screens: [...v.screens.filter((x) => x.route !== s.route), s] }; }
    case "flow": return { ...v, flows: [...v.flows, ev["flow"] as LabFlow] };
    case "scenario": return { ...v, scenarios: [...v.scenarios, ev["result"] as LabWording].slice(-200) };
    case "waiting": return { ...v, waiting: typeof ev["message"] === "string" ? ev["message"] : null };
    case "done": return labViewFromReport(ev["report"] as LabReport);
    default: return v;
  }
}

export interface LearnedLite {
  repoName: string; commit: string; dirty: boolean; learnedAt: string; cached: boolean;
  counts: { trackedFiles: number; filesRead: number; docs: number; copyFiles: number };
  docs: { path: string; title: string; kind: string }[];
  rules: { text: string; source: string }[];
  screens: { route: string; source: string; words: string[] }[];
  bundled: { file: string; listKey: string; items: { id: string; label: string }[] }[];
  runCommands: { id: string; argv: string[]; cwd: string; source: string; label: string; kind: string }[];
  rejectedCommands: { text: string; source: string; reason: string }[];
  qaMcp: { url: string; source: string } | null;
  appIdentity: { identifier?: string; productName?: string; processNames: string[] };
  featureMap: { id: string; title: string; entryPoint: string; origin: string; expectedResult: string }[];
  testIdeas: { id: string; kind: string; title: string; expected: string }[];
  flowIdeas: { flowId: string; title: string }[];
  notes: string[];
  understanding: { whatItIs: string; howToRun: string; rulesAndLimits: string[]; mainFeatures: string[]; flows: string[]; sources: string[]; markdown: string };
}

export const percent = (n: number | null | undefined): string => (n === null || n === undefined ? "n/a" : `${Math.round(n * 100)}%`);
