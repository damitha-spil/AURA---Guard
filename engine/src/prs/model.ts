// What a pull request host said, as plain states. Pure functions. The rule everywhere: something that was
// not read, not understood or only partly read is "unknown", never "no conflicts" or "passing".

import { detectSecrets } from "../mask/detectors.ts";

export type ConflictState = "conflicts" | "clean" | "computing" | "unknown";
export type ReviewState = "approved" | "changes-requested" | "waiting" | "unknown";
export type CheckResult = "passed" | "failed" | "pending" | "skipped" | "unknown";
export type ChecksState = "failing" | "pending" | "passing" | "none" | "unknown";
export type PrState = "open" | "merged" | "closed";

export interface Conflict { state: ConflictState; hostValue: string; note: string }

/** A part of the answer that was read, or why it could not be. */
export type Section<T> = { available: true; value: T; truncated: boolean } | { available: false; reason: string };

export const shown = <T>(value: T, truncated = false): Section<T> => ({ available: true, value, truncated });
export const unavailable = <T>(reason: string): Section<T> => ({ available: false, reason });

/** Size and age limits behind the "large" and "stale" badges. */
export const LARGE_FILES = 30;
export const LARGE_LINES = 800;
export const STALE_DAYS = 14;

const NOT_OPEN = "The pull request is not open, so any merge status the host still holds may be old.";

const AZURE: Record<string, [ConflictState, string]> = {
  conflicts: ["conflicts", "Azure DevOps tried the merge and found conflicts."],
  succeeded: ["clean", "Azure DevOps' last test merge succeeded."],
  queued: ["computing", "Azure DevOps has queued the test merge. Refresh in a moment."],
  notSet: ["computing", "Azure DevOps has not computed a test merge yet."],
  rejectedByPolicy: ["unknown", "Azure DevOps reports the merge as rejected by policy, which says nothing about conflicts."],
  failure: ["unknown", "Azure DevOps reports that the test merge failed."],
};

export function conflictFromAzure(mergeStatus: unknown, state: PrState): Conflict {
  const value = typeof mergeStatus === "string" ? mergeStatus.slice(0, 40) : "";
  if (state !== "open") return { state: "unknown", hostValue: value, note: NOT_OPEN };
  const hit = Object.hasOwn(AZURE, value) ? AZURE[value] : undefined;
  if (hit) return { state: hit[0], hostValue: value, note: hit[1] };
  return { state: "unknown", hostValue: value, note: "Azure DevOps gave no merge status that REO understands." };
}

export function conflictFromGithub(mergeable: unknown, mergeableState: unknown, state: PrState): Conflict {
  const detail = typeof mergeableState === "string" ? mergeableState.slice(0, 40) : "";
  const hostValue = `mergeable=${mergeable === undefined ? "missing" : String(mergeable).slice(0, 10)}${detail ? `, mergeable_state=${detail}` : ""}`;
  const make = (s: ConflictState, note: string): Conflict => ({ state: s, hostValue, note });
  if (state !== "open") return make("unknown", NOT_OPEN);
  if (mergeable === null) return make("computing", "GitHub is still computing whether this can merge. Refresh in a moment.");
  if (mergeable === false) return make("conflicts", "GitHub reports that this cannot be merged because of conflicts.");
  if (mergeable === true && detail !== "dirty") {
    return make("clean", detail && detail !== "clean" ? `GitHub reports no conflicts. Its merge state is "${detail}", so something else may still hold the merge.` : "GitHub reports no conflicts.");
  }
  return make("unknown", "GitHub gave no usable mergeability answer.");
}

/** Azure votes: 10 approved, 5 approved with suggestions, 0 none, -5 waiting for author, -10 rejected. */
export function reviewFromAzure(reviewers: unknown): ReviewState {
  if (!Array.isArray(reviewers)) return "unknown";
  const list = reviewers as { vote?: unknown; isRequired?: unknown }[];
  if (list.some((r) => Number(r?.vote) < 0)) return "changes-requested";
  if (list.some((r) => r?.isRequired === true && !(Number(r.vote) > 0))) return "waiting";
  return list.some((r) => Number(r?.vote) > 0) ? "approved" : "waiting";
}

/** Each person's latest decision counts; a plain comment does not replace it. Reviews arrive oldest first. */
export function reviewFromGithub(reviews: unknown): ReviewState {
  if (!Array.isArray(reviews)) return "unknown";
  const states = [...latestGithubDecisions(reviews).values()];
  if (states.includes("CHANGES_REQUESTED")) return "changes-requested";
  return states.includes("APPROVED") ? "approved" : "waiting";
}

export function latestGithubDecisions(reviews: unknown[]): Map<string, string> {
  const latest = new Map<string, string>();
  for (const r of reviews as { user?: { login?: unknown }; state?: unknown }[]) {
    const state = String(r?.state ?? "");
    if (state === "APPROVED" || state === "CHANGES_REQUESTED" || state === "DISMISSED") latest.set(String(r?.user?.login ?? ""), state);
  }
  return latest;
}

export function checksState(results: CheckResult[], complete: boolean): ChecksState {
  if (results.includes("failed")) return "failing";
  if (!complete) return "unknown";
  if (results.includes("pending")) return "pending";
  if (results.includes("unknown")) return "unknown";
  return results.length ? "passing" : "none";
}

/** Text from the host with every secret-like value replaced, before it is shown. */
export function redact(text: string): string {
  const spans = detectSecrets(text).sort((a, b) => a.start - b.start);
  let out = "";
  let at = 0;
  for (const s of spans) {
    if (s.end <= at) continue;
    if (s.start >= at) out += `${text.slice(at, s.start)}[hidden: ${s.kind}]`;
    at = s.end;
  }
  return out + text.slice(at);
}

/** Host text, redacted and then cut to a length (so a cut cannot leave half a secret unrecognised). */
export const hostText = (v: unknown, max = 300): string => redact(String(v ?? "")).slice(0, max);
