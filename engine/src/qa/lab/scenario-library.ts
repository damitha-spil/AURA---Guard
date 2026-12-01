// Scenarios belong to the app under test. REO knows only their format (scenario-types.ts) and where to look:
// a folder at the root of the target repo whose name ends in "-scenarios" (for example "<NAME>-scenarios/"), or a
// folder the owner names for a run. Nothing about any one app is in REO. Invalid files are reported, not trusted.
// A scenario file can never change the forbidden-action list.

import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { basename, join, resolve, sep } from "node:path";
import type { Scenario } from "./scenario-types.ts";

export const MAX_SCENARIOS = 200;
export const MAX_WORDINGS = 30;
export const MAX_SCENARIO_FILE_BYTES = 256 * 1024;
const SCENARIOS_FOLDER = /^[A-Za-z0-9._-]+-scenarios$/i;

export function validateScenario(s: unknown): string | null {
  const x = s as Partial<Scenario> | null;
  if (!x || typeof x !== "object") return "not an object";
  if (typeof x.id !== "string" || !/^[a-z0-9][a-z0-9-]{1,60}$/.test(x.id)) return "id must be lower-case words with dashes";
  if (typeof x.title !== "string") return "title missing";
  if (x.set !== "quick" && x.set !== "full") return "set must be quick or full";
  if (typeof x.company !== "string") return "company missing (use an invented one)";
  if (typeof x.readOnly !== "boolean") return "readOnly missing";
  if (!x.input || !Array.isArray(x.input.prompts) || x.input.prompts.length === 0 || x.input.prompts.length > MAX_WORDINGS || x.input.prompts.some((p) => typeof p !== "string")) return "input.prompts needs 1 to 30 texts";
  if (!x.expect || !x.expect.tools || !Array.isArray(x.expect.tools.expected) || !Array.isArray(x.expect.tools.forbidden)) return "expect.tools needs expected and forbidden lists";
  if (x.stop !== "approval" && x.stop !== "answer") return "stop must be approval or answer";
  return null;
}

/**
 * The scenarios folder of a repo: the folder the owner named (inside the repo), else the one folder at the repo root
 * named "<something>-scenarios". With several, the one that starts with the repo's own name wins, then the first by name.
 */
export function findScenariosDir(repoPath: string, configured?: string): string | null {
  const root = resolve(repoPath);
  const isDir = (p: string): boolean => { try { const st = lstatSync(p); return st.isDirectory() && !st.isSymbolicLink(); } catch { return false; } };
  if (configured) {
    const dir = resolve(root, configured);
    return (dir.startsWith(root + sep) && isDir(dir)) ? dir : null;
  }
  if (!isDir(root)) return null;
  const found = readdirSync(root).filter((n) => SCENARIOS_FOLDER.test(n) && isDir(join(root, n))).sort();
  if (!found.length) return null;
  const mine = basename(root).toLowerCase();
  return join(root, found.find((n) => n.toLowerCase().startsWith(mine)) ?? found[0]!);
}

export interface LoadedScenarios { dir: string | null; scenarios: Scenario[]; problems: { file: string; problem: string }[] }

export function loadScenarios(dir: string | null): LoadedScenarios {
  const out: Scenario[] = [];
  const problems: LoadedScenarios["problems"] = [];
  if (!dir || !existsSync(dir)) return { dir, scenarios: out, problems };
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".json") && n !== "flows.json").sort()) {
    try {
      const file = join(dir, f);
      if (lstatSync(file).size > MAX_SCENARIO_FILE_BYTES) { problems.push({ file: f, problem: "file is too large" }); continue; }
      const j = JSON.parse(readFileSync(file, "utf8")) as unknown;
      for (const s of Array.isArray(j) ? j : [j]) {
        const bad = validateScenario(s);
        if (bad) problems.push({ file: f, problem: bad });
        else if (!out.some((o) => o.id === (s as Scenario).id) && out.length < MAX_SCENARIOS) out.push(s as Scenario);
      }
    } catch (e) {
      problems.push({ file: f, problem: `not valid JSON (${(e as Error).message.slice(0, 60)})` });
    }
  }
  return { dir, scenarios: out, problems };
}

/** The quick set is about ten minutes; the full set includes it. */
export const forSet = (all: Scenario[], set: "quick" | "full"): Scenario[] => (set === "quick" ? all.filter((s) => s.set === "quick") : all);
