// Chat actions, step 1: what KIND of message is this? Plain rules, no model, no files, no network.
//
//   question     asks something ("can you QA something?", "what can you do?", "how do I run the lab?")
//   instruction  tells REO to do something ("QA the Aura app", "run git status in aura")
//   follow-up    a short reply to what REO just offered ("yes", "go ahead", "not now")
//   correction   a complaint, a negation or a clarification ("I haven't told you to QA yet, I just asked")
//   other        anything else; the normal answer pipeline handles it
//
// A question or a correction never starts work. The planner (plan.ts) reads `kind` first.

import type { ChatTurn } from "../answer.ts";

export type MessageKind = "question" | "instruction" | "follow-up" | "correction" | "other";

export interface Classified {
  kind: MessageKind;
  reason: string;
  /** "can you ...", "could you ...": a question in the form of a request. */
  polite: boolean;
  /** "how do I ...", "how does ...": asks for an explanation, never for the thing itself. */
  howTo: boolean;
  /** Set on a follow-up: the reply says yes or no. */
  reply?: "yes" | "no";
}

export const norm = (s: string): string => s.replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim().toLowerCase();

const YES = /^(?:(?:yes|yep|yeah|yup|ok|okay|sure|please|y)[ ,.!]*)+(?:(?:go ahead|do it|run it|start it|go|confirm|that'?s fine|sounds good)[ ,.!]*)?$|^(?:go ahead|do it|run it|start it|confirm|sounds good|yes please)[ ,.!]*$/;
const NO = /^(?:(?:no|nope|nah|not now|not yet|cancel|never ?mind|skip it|don'?t|do not|stop|leave it|forget it)[ ,.!]*)+$/;

const CORRECTION = [
  /\bi (?:haven'?t|have not|hadn'?t|had not|didn'?t|did not|never) (?:told|asked|said|wanted|meant|requested)\b/,
  /\bi (?:just|only) (?:asked|wanted to know|wondered|was asking)\b/,
  /\b(?:that'?s|that is|this is) not what i\b/,
  /\bnot what i (?:asked|meant|wanted|said)\b/,
  /\bwhy did you (?:run|start|launch|do|open|click|build)\b/,
  /\byou (?:shouldn'?t|should not|weren'?t supposed|were not supposed|didn'?t need to|did not need to) \b/,
  /\bi (?:said|meant) (?:don'?t|not|no)\b/,
  /\b(?:don'?t|do not|never|no need to|hold off|wait,?|not yet)\b[^.?!]{0,30}\b(?:qa|test|run|start|launch|click|build|do)\b/,
  /\bi (?:didn'?t|did not) (?:ask|tell|want) (?:you )?to\b/,
  /\bplease (?:don'?t|do not|stop)\b/,
];

const POLITE = /^(?:(?:hey|hi|ok|okay|so|and|now|then)[ ,]+)?(?:can|could|would|will) (?:you|we|reo)\b|^(?:are you able to|is it possible to|do you think you could|would it be possible to|is reo able to)\b/;
const HOW_TO = /^(?:how (?:do|can|could|should|would|does|did|to|will)|how'?s)\b|^what'?s the (?:way|best way)\b|^(?:explain|describe) how\b/;
const WH = /^(?:what|what'?s|which|who|whom|whose|when|where|why|is|are|was|were|does|has|have|had|do(?= (?:you|we|they|i|the|our|these|those|any|all)\b)|did(?= (?:you|we|they|i|the|our)\b)|any|how (?:many|much|long|often)|tell me|is there|are there)\b/;

const POLITE_PREFIX = String.raw`(?:(?:hey|hi|ok|okay|so|and|now|then|reo)[ ,]+)*(?:(?:please|pls|kindly|just|go ahead and|let'?s|i want you to|i need you to|i'd like you to|i would like you to|can you please|could you please|would you please)[ ,]+)*`;
const VERBS = [
  "run", "start", "launch", "kick off", "qa", "test", "retest", "learn", "study", "understand", "read", "show", "list", "open", "explain", "restore", "put back",
  "stop", "cancel", "abort", "check", "review", "diff", "add", "create", "make", "note", "remember", "set up", "install", "summarise", "summarize",
  "give me", "get me", "find", "compare", "scan", "audit", "probe", "crawl", "execute", "do", "write", "compose", "git", "npm", "cargo", "ls", "dir", "cat", "type",
  "what changed", "pull", "tell me", "fetch", "build", "restart", "delete", "remove", "rename", "move", "copy", "commit", "push", "update", "upgrade", "uninstall",
];
const IMPERATIVE = new RegExp(`^${POLITE_PREFIX}(?:${VERBS.map((v) => v.replace(/ /g, "\\s+")).join("|")})\\b`);

/** True when the last REO message made an offer (a stored card says "proposed"), so a short yes/no is about it. */
export function lastOffer(history: ChatTurn[]): ChatTurn | null {
  const last = [...history].reverse().find((t) => t.role === "assistant");
  return last ?? null;
}

export function classifyMessage(message: string, _history: ChatTurn[] = []): Classified {
  const m = norm(message ?? "");
  const base = { polite: false, howTo: false };
  if (!m) return { kind: "other", reason: "empty message", ...base };
  if (m.startsWith("/")) return { kind: "other", reason: "a slash command", ...base };

  if (YES.test(m)) return { kind: "follow-up", reason: "says yes", reply: "yes", ...base };
  if (NO.test(m)) return { kind: "follow-up", reason: "says no", reply: "no", ...base };

  for (const re of CORRECTION) {
    if (re.test(m)) return { kind: "correction", reason: "a complaint or a clarification; nothing may start", ...base };
  }

  const polite = POLITE.test(m);
  const howTo = HOW_TO.test(m);
  if (polite || howTo) return { kind: "question", reason: polite ? "an ability question (can you ...)" : "asks how something is done", polite, howTo };
  if (WH.test(m)) return { kind: "question", reason: "starts like a question", ...base };
  if (IMPERATIVE.test(m)) return { kind: "instruction", reason: "starts with an action word", ...base };
  if (m.endsWith("?")) return { kind: "question", reason: "ends with a question mark", ...base };
  return { kind: "other", reason: "no clear request", ...base };
}
