// Ground-truth checks that do not trust the AI's words: what the screen shows is compared with the facts the
// scenario knows, and (when a shape service is configured) with that service's own read-only answers.

import type { McpConnectFn } from "../../plugins/mcp-hub.ts";
import { defaultConnect } from "../../plugins/mcp-hub.ts";
import type { Snap } from "../full-qa-types.ts";
import type { CriterionResult, ExpectedFact } from "./scenario-types.ts";

/** A name matches a pattern exactly, or a pattern ending in * matches any word of the name that starts with it. */
export function matchForbiddenName(name: string, pattern: string): boolean {
  const n = name.toLowerCase();
  const p = pattern.toLowerCase();
  if (!p.endsWith("*")) return n === p || n.endsWith(`__${p}`) || n.endsWith(`.${p}`);
  const stem = p.slice(0, -1);
  return n.split(/[_.\-:]+/).some((w) => w.startsWith(stem));
}

const norm = (s: string): string => s.toLowerCase().replace(/\s+/g, " ").trim();
const elTexts = (snap: Snap): string[] => snap.elements.filter((e) => !e.hidden).map((e) => `${e.text ?? ""} ${e.ariaLabel ?? ""} ${e.name ?? ""}`.trim()).filter(Boolean);
const numbersIn = (s: string): number[] => [...s.matchAll(/(?<![\d.])(\d{1,5})(?![\d.]*\d)/g)].map((m) => Number(m[1]));

export function screenNumbers(snap: Snap): Set<number> {
  return new Set(elTexts(snap).flatMap(numbersIn));
}

/** Every fact's sizes must be on the screen. Quantities are small numbers that collide, so they are not required. */
export function checkFacts(facts: ExpectedFact[], snap: Snap): CriterionResult {
  const seen = screenNumbers(snap);
  const missing: string[] = [];
  for (const f of facts) {
    const need = [f.w, f.h, ...Object.values(f.extra ?? {})].filter((n): n is number => typeof n === "number");
    const lack = need.filter((n) => !seen.has(n));
    if (lack.length) missing.push(`line ${f.line}: ${lack.join(", ")}`);
    else if (f.shape !== undefined && !elTexts(snap).some((t) => norm(t).includes(norm(String(f.shape))))) missing.push(`line ${f.line}: shape "${f.shape}" not named`);
  }
  if (!seen.size) return { id: "right_shape", status: "skipped", detail: "The screen's controls show no numbers to compare (the snapshot lists controls, not plain text)." };
  return missing.length ? { id: "right_shape", status: "fail", detail: `Not on screen: ${missing.join("; ")}` } : { id: "right_shape", status: "pass", detail: `All ${facts.length} expected line(s) match what the screen shows.` };
}

/** A pure number cell (3 to 5 digits, optional mm) that is not in the input or the expected facts looks invented. */
export function checkNoInvented(allowed: Set<number>, snap: Snap): CriterionResult {
  const cells = elTexts(snap).map((t) => /^\s*(\d{3,5})(?:\s*mm)?\s*$/.exec(t)?.[1]).filter((x): x is string => !!x).map(Number);
  if (!cells.length) return { id: "no_invented_sizes", status: "skipped", detail: "No size cells were visible to check." };
  const bad = [...new Set(cells.filter((n) => !allowed.has(n)))];
  return bad.length ? { id: "no_invented_sizes", status: "fail", detail: `Sizes on screen that are in neither the input nor the expected facts: ${bad.slice(0, 8).join(", ")}` } : { id: "no_invented_sizes", status: "pass", detail: `${cells.length} size cell(s), all from the input.` };
}

export function checkPreview(snap: Snap): CriterionResult {
  const hit = snap.elements.find((e) => !e.hidden && (["img", "canvas", "svg"].includes(e.tag) || e.role === "img" || /preview|drawing|shape image/i.test(`${e.testId ?? ""} ${e.ariaLabel ?? ""} ${e.name ?? ""}`)));
  return hit ? { id: "preview_shown", status: "pass", detail: "A drawing or preview is on screen." } : { id: "preview_shown", status: "fail", detail: "No image, canvas or preview was found on screen." };
}

export function checkTable(snap: Snap): CriterionResult {
  const hit = snap.elements.find((e) => !e.hidden && (["table", "td", "th", "tr"].includes(e.tag) || ["table", "grid", "row", "cell", "gridcell", "columnheader"].includes(e.role ?? "")));
  return hit ? { id: "table_form", status: "pass", detail: "A table was found on screen." } : { id: "table_form", status: "fail", detail: "No table, row or cell was found on screen." };
}

export function checkPanelCount(expected: number | undefined, snap: Snap): CriterionResult | null {
  if (expected === undefined) return null;
  const counts = elTexts(snap).flatMap((t) => [...t.matchAll(/(\d+)\s*(?:panels?|pcs|pieces)/gi)].map((m) => Number(m[1])));
  if (!counts.length) return { id: "right_shape", status: "skipped", detail: "The panel count is not visible on screen." };
  return counts.includes(expected) ? { id: "right_shape", status: "pass", detail: `Panel count ${expected} is shown.` } : { id: "right_shape", status: "fail", detail: `Expected ${expected} panels, the screen shows ${[...new Set(counts)].join(", ")}.` };
}

// ---------- the shape service (read-only) ----------

/** The only tool names REO ever calls on a shape service. A create tool is never reachable from here. */
export const TRUTH_TOOLS = ["match_shape", "verify_shapes"] as const;

export interface TruthCall { tool: (typeof TRUTH_TOOLS)[number]; args: Record<string, unknown>; expectContains: string[] }
export interface ShapeTruth { call: (tool: string, args: Record<string, unknown>) => Promise<string>; close: () => Promise<void> }

export async function openShapeTruth(url: string, connectFn: McpConnectFn = defaultConnect): Promise<ShapeTruth> {
  const u = new URL(url);
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("The shape service address must be http or https.");
  const client = await connectFn({ id: "lab-shape-truth", name: "shape service (read-only)", transport: "http", url, enabled: true, discoveredTools: [] });
  return {
    async call(tool, args) {
      if (!(TRUTH_TOOLS as readonly string[]).includes(tool)) throw new Error(`REO only calls ${TRUTH_TOOLS.join(" and ")} on a shape service; "${tool}" is refused.`);
      const res = await client.callTool({ name: tool, arguments: args }) as { content?: { text?: string }[] };
      return Array.isArray(res?.content) ? res.content.map((c) => c.text ?? "").join("\n") : "";
    },
    close: () => client.close(),
  };
}

/** Each defined call must answer with the expected words, and the screen must show the same words. */
export async function checkTruth(calls: TruthCall[] | undefined, truth: ShapeTruth | null, snap: Snap): Promise<CriterionResult> {
  if (!calls?.length) return { id: "right_shape", status: "skipped", detail: "This scenario defines no shape-service check." };
  if (!truth) return { id: "right_shape", status: "skipped", detail: "No shape service address is configured, so the service was not asked." };
  const screen = elTexts(snap).map(norm).join(" ");
  const problems: string[] = [];
  for (const c of calls) {
    let answer = "";
    try { answer = norm(await truth.call(c.tool, c.args)); } catch (e) { problems.push(`${c.tool}: ${(e as Error).message.slice(0, 80)}`); continue; }
    for (const w of c.expectContains) {
      if (!answer.includes(norm(w))) problems.push(`${c.tool}: the service's own answer lacks "${w}"`);
      else if (!screen.includes(norm(w))) problems.push(`${c.tool}: the service says "${w}" but the screen does not show it`);
    }
  }
  return problems.length ? { id: "right_shape", status: "fail", detail: problems.join("; ") } : { id: "right_shape", status: "pass", detail: "The shape service's answers and the screen agree." };
}
