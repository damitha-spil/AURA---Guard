// Chat: does this message ask for a FULL multi-layer QA run of a named app? Pure and deterministic:
// no model, no network, no files. It is deliberately narrow. It fires only on an explicit imperative
// ("do full QA on Aura") that names a scope word and an app. Questions ("how do I do full QA on
// Aura?"), negations ("don't run full QA on Aura") and change-scoped QA ("QA PR 12") never match.

export interface FullQaIntent {
  /** The app name as the user wrote it (lower case); matched against saved MCP servers later. */
  app: string;
}

const norm = (s: string): string => s.replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim().toLowerCase();

const NEGATION = /\b(?:don'?t|do not|dont|never|stop|without|no need to|not now|cancel)\b/;
const QUESTION_START = /^(?:how|what|why|when|where|who|whom|which|is|are|was|were|does|did|should|explain|tell me|describe|show me how|any idea)\b/;
const HOW_ANYWHERE = /\bhow (?:do|does|to|can|should|would|could|will|did)\b|\bwhat (?:is|does|are)\b/;
/** Change-scoped QA belongs to the diff-based QA agent. */
const CHANGE_SCOPED = /\bpr\s*#?\d+|\bpull request\b|\bbranch\b|\bcommit\b|\bdiff\b|\bthis change\b|\blatest change/;
const IMPERATIVE = /^(?:(?:hey|hi|ok|okay|so|and|now|then)[ ,]+)?(?:(?:please|pls|can you|could you|would you|will you|kindly|go ahead and|let'?s|i want you to|i need you to|i'd like you to|just)[ ,]+)*(?:do|run|perform|start|launch|execute|kick off|give me|test|qa|check)\b/;
/** The short command with no verb: "full QA on Aura". Nothing may follow the app name. */
const BARE_COMMAND = /^(?:full|complete|end[- ]to[- ]end) (?:qa|test|testing)(?: test| run| pass)? (?:on|for|of) (?:the )?[a-z0-9][\w.-]*(?: app| application)?(?: please)?[.!]*$/;
/** "QA the Aura app": naming a whole app asks for the full run, with no scope word needed. */
const WHOLE_APP = /\b(?:qa|test)\s+(?:the\s+|my\s+|our\s+)?([a-z0-9][\w.-]*)\s+(?:app|application)(?:\s+please)?\s*[.!?]*$/;
const SCOPE = /\b(?:full|whole|complete|entire|end[- ]to[- ]end|e2e|selenium|playwright|everything)\b/;
const TEST_WORD = /\b(?:qa|q\.a\.|tests?|testing|selenium|playwright|audit)\b/;
const GENERIC = new Set(["it", "this", "that", "them", "everything", "all", "app", "the", "my", "our", "a", "an", "these", "those", "here", "there", "me", "us", "you", "full", "whole", "complete", "entire", "and", "qa", "test", "tests", "testing"]);
const FILLER = new Set(["the", "my", "our", "app", "application", "project", "software", "program", "system"]);

function cleanApp(raw: string): string | null {
  const words = raw.split(/[\s,]+/).filter(Boolean).filter((w) => !FILLER.has(w));
  const first = words[0]?.replace(/[^a-z0-9._-]/g, "") ?? "";
  if (!first || first.length < 2 || GENERIC.has(first)) return null;
  return first;
}

export function detectFullQa(message: string): FullQaIntent | null {
  const m = norm(message ?? "");
  if (!m || m.length > 300 || m.startsWith("/")) return null;
  if (NEGATION.test(m) || QUESTION_START.test(m) || HOW_ANYWHERE.test(m) || CHANGE_SCOPED.test(m)) return null;
  if (!(IMPERATIVE.test(m) || BARE_COMMAND.test(m))) return null;
  const whole = WHOLE_APP.exec(m);
  const named = whole ? cleanApp(whole[1]!) : null;
  if (named) return { app: named };
  if (!SCOPE.test(m) || !TEST_WORD.test(m)) return null;
  // "... on/for/of/against Aura" (first such preposition after the scope word)
  const scopeAt = m.search(SCOPE);
  const afterScope = m.slice(scopeAt);
  const prep = /\b(?:on|for|of|against|in)\s+((?:the\s+|my\s+|our\s+)?[a-z0-9][\w.-]*)/.exec(afterScope);
  if (prep) {
    const app = cleanApp(prep[1]!);
    if (app) return { app };
  }
  // "test the whole aura app"
  const direct = /\b(?:full|whole|complete|entire)\s+(?:qa\s+|test\s+)?(?:of\s+)?(?:the\s+)?([a-z0-9][\w.-]*)(?:\s+(?:app|application))?\s*[.!]*$/.exec(m);
  if (direct) {
    const app = cleanApp(direct[1]!);
    if (app) return { app };
  }
  return null;
}
