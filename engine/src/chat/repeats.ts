// Requests the user keeps repeating, counted on this computer by shared words. No model and no new store:
// it reads the chats REO already keeps (their text is masked) and masks each line again. It only SUGGESTS
// saving a prompt; nothing is saved until the owner presses the button.

import { maskOutgoing } from "../mask/mask.ts";
import { overlapRatio } from "../vault/hygiene.ts";
import { WITHHELD } from "./store.ts";
import type { ChatStore } from "./store.ts";

/** Two requests count as the same when this share of the shorter one's words appears in the other. */
export const REPEAT_OVERLAP = 0.8;
/** ...and the shorter one has at least this share of the longer one's words, so a short line does not match everything. */
export const REPEAT_SIZE_RATIO = 0.6;
/** Asked at least this many times before REO suggests anything. */
export const REPEAT_MIN_TIMES = 3;
/** Shorter requests ("yes", "run it again") are not worth a saved prompt. */
export const REPEAT_MIN_WORDS = 4;
/** Safety limits: only the newest chats are read, and few suggestions are shown. */
export const REPEAT_MAX_CHATS = 100;
export const REPEAT_MAX_SUGGESTIONS = 3;
const MAX_MESSAGES_COMPARED = 600;

export interface Repeat { text: string; times: number }

const wordsOf = (s: string): Set<string> => new Set(s.toLowerCase().match(/[a-z0-9]{2,}/g) ?? []);

/** `messages` are newest first; the newest wording of each repeated request is the one suggested. */
export function findRepeats(messages: string[], saved: string[] = []): Repeat[] {
  const groups: { text: string; words: Set<string>; times: number }[] = [];
  const same = (a: Set<string>, b: Set<string>): boolean => overlapRatio(a, b) >= REPEAT_OVERLAP && Math.min(a.size, b.size) / Math.max(a.size, b.size) >= REPEAT_SIZE_RATIO;
  for (const raw of messages.slice(0, MAX_MESSAGES_COMPARED)) {
    const t = raw.replace(/\s+/g, " ").trim();
    if (!t || t === WITHHELD || t.startsWith("/") || t.startsWith("!")) continue;
    const m = maskOutgoing(t);
    if (!m.ok) continue;
    const words = wordsOf(m.text);
    if (words.size < REPEAT_MIN_WORDS) continue;
    const g = groups.find((x) => same(x.words, words));
    if (g) g.times++;
    else groups.push({ text: m.text, words, times: 1 });
  }
  const savedWords = saved.map(wordsOf);
  return groups.filter((g) => g.times >= REPEAT_MIN_TIMES && !savedWords.some((s) => s.size > 0 && same(s, g.words)))
    .sort((a, b) => b.times - a.times).slice(0, REPEAT_MAX_SUGGESTIONS).map((g) => ({ text: g.text, times: g.times }));
}

export function repeatedRequests(store: ChatStore, saved: string[]): Repeat[] {
  const texts: string[] = [];
  for (const row of store.list().slice(0, REPEAT_MAX_CHATS)) {
    for (const m of (store.get(row.id)?.messages ?? []).slice().reverse()) if (m.role === "user") texts.push(m.text);
  }
  return findRepeats(texts, saved);
}
