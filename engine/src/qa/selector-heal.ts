// Self-healing for saved suites: find the control a stale selector most likely meant. It answers only
// when exactly one control is clearly the most similar.

import type { Snap, SnapEl } from "./full-qa-types.ts";

const tokens = (s: string): string[] => s.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 1);
/** Share of words two names must have in common to count as the same control. */
export const HEAL_MIN_SIMILARITY = 0.6;

function similarity(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  const set = new Set(b);
  return a.filter((t) => set.has(t)).length / Math.max(a.length, b.length);
}

export function healSelector(selector: string, snap: Snap): SnapEl | null {
  const wanted = /\[(?:data-testid|aria-label)=["']([^"']+)["']\]/.exec(selector)?.[1] ?? /^text=(.+)$/.exec(selector)?.[1];
  if (!wanted) return null;
  const want = tokens(wanted);
  const scored = snap.elements
    .filter((e) => e.ref && !e.disabled)
    .map((e) => ({ e, score: Math.max(...[e.testId, e.ariaLabel, e.name, e.text].map((v) => (v ? similarity(want, tokens(v)) : 0))) }))
    .filter((x) => x.score >= HEAL_MIN_SIMILARITY)
    .sort((a, b) => b.score - a.score);
  if (!scored.length) return null;
  return scored.length === 1 || scored[0]!.score > scored[1]!.score ? scored[0]!.e : null;
}
