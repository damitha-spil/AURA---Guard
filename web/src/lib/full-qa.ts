// Full QA card state: built live from the engine's `fullqa` NDJSON events, or from the stored result.

export type FqStatus = "passed" | "failed" | "skipped" | "blocked";
export interface FqPhase { id: string; title: string; status: FqStatus; reason?: string; counts: { passed: number; failed: number; skipped: number; blocked: number }; durationMs: number; notes?: string[] }
export interface FqAction { seq: number; phase: string; kind: string; route: string; target: string; via: string; status: "passed" | "failed" | "flaky" | "skipped"; durationMs: number; detail: string; risk?: string; riskReason?: string; force?: boolean; hidden?: boolean }
export interface FqFailure { id: string; phase: string; title: string; route: string; target: string; expected: string; actual: string; severity: string; forceOnly?: boolean; screenshot?: string; confirmedBy?: string; reproSteps?: string[]; seed?: number }
export interface FqRoute { route: string; visited: boolean; found: number; clicked: number; notReached: { label: string; reason: string }[]; failures: number; overflow: Record<string, boolean> }
export interface FqResult {
  runId: string; app: string; verdict: string; notice: string; durationMs: number; phases: FqPhase[]; actions: FqAction[]; actionsDropped?: number;
  routes: FqRoute[]; coverage: { found: number; clicked: number; notReached: number }; failures: FqFailure[]; flaky: string[];
  hidden: { label: string; route: string; reason?: string; outcome: string; via?: string }[];
  a11y: { route: string; rule: string; detail: string; impact: string; source: string }[];
  security: { tool: string; severity: string; detail: string }[];
  riskyClicks: { label: string; route: string; risk: string; reason?: string; via: string }[];
  readiness: { id: string; label: string; status: string; howToEnable?: string; usedFor: string }[];
  totals: { passed: number; failed: number; skipped: number; blocked: number }; seed: number; screenshots: string[]; cancelled: boolean;
}
export interface FqView {
  runId: string; app: string; notice: string;
  /** The plan: every layer in order, with its state as it arrives. */
  phases: FqPhase[]; running: string | null; plan: { id: string; title: string }[];
  actions: FqAction[]; failures: FqFailure[]; routes: FqRoute[];
  result?: FqResult;
  /** Set while the run waits for the owner, for example to sign in. */
  waiting?: string | null;
}

const MAX_LIVE_ACTIONS = 300;

export const emptyView = (): FqView => ({ runId: "", app: "", notice: "", phases: [], running: null, plan: [], actions: [], failures: [], routes: [] });

export function viewFromResult(r: FqResult): FqView {
  return { runId: r.runId, app: r.app, notice: r.notice, phases: r.phases, running: null, plan: r.phases.map((p) => ({ id: p.id, title: p.title })), actions: r.actions, failures: r.failures, routes: r.routes, result: r };
}

export function applyFullQaEvent(v: FqView, ev: Record<string, unknown>): FqView {
  switch (ev["kind"]) {
    case "start":
      return { ...emptyView(), runId: String(ev["runId"] ?? ""), app: String(ev["app"] ?? ""), notice: String(ev["notice"] ?? ""), plan: (ev["phases"] as FqView["plan"]) ?? [] };
    case "phase": {
      const p = ev["phase"] as FqPhase;
      if (ev["state"] === "running") return { ...v, running: p.id };
      return { ...v, running: v.running === p.id ? null : v.running, phases: [...v.phases.filter((x) => x.id !== p.id), p] };
    }
    case "action":
      return { ...v, actions: [...v.actions, ev["action"] as FqAction].slice(-MAX_LIVE_ACTIONS) };
    case "waiting":
      return { ...v, waiting: typeof ev["message"] === "string" ? ev["message"] : null };
    case "failure":
      return { ...v, failures: [...v.failures, ev["failure"] as FqFailure] };
    case "route": {
      const r = ev["route"] as FqRoute;
      return { ...v, routes: [...v.routes.filter((x) => x.route !== r.route), r] };
    }
    case "done":
      return viewFromResult(ev["result"] as FqResult);
    default:
      return v;
  }
}

/** The address of a saved picture for an <img>. The engine only serves pictures inside a run's own folder. */
export const fullQaPictureUrl = (path: string): string => `/api/qa/artifact?path=${encodeURIComponent(path)}`;
