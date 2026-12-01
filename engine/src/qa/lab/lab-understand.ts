// Skill "understand-repo-first" (plugin/aura-guard/skills/understand-repo-first): the first step of every QA run,
// for any repo. REO reads the repo's own docs (README, AGENTS/CLAUDE, handoff notes, docs/, ADRs, SKILL.md, ai-log)
// and writes a short understanding: what the app is, how to run it, its rules and safety limits, its main features
// and flows. The rest of the run uses it: the run command and QA address, the screens and flows it tests, and the
// limits it shows the owner before anything starts. Fixed rules only, nothing app-specific, no model.
// A model may later be asked to polish it, but only through REO's confirm and masking gates.

import { maskOutgoing } from "../../mask/mask.ts";
import type { FlowIdea, LearnedData, LearnedDoc, LearnedRule, LearnedScreen, RunCommand, Understanding } from "./lab-types.ts";

export const MAX_UNDERSTANDING_RULES = 8;
export const MAX_UNDERSTANDING_FEATURES = 12;
export const MAX_UNDERSTANDING_FLOWS = 8;
const MAX_SENTENCE = 320;

function clean(text: string, max = MAX_SENTENCE): string {
  const t = text.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[`*_>#]/g, "").replace(/\s+/g, " ").trim().slice(0, max);
  const m = maskOutgoing(t);
  return m.ok ? m.text : "[withheld: looked like a secret]";
}

/** The first plain paragraph of a document: not a heading, table, list, code, badge or HTML line. */
export function firstParagraph(text: string): string | null {
  for (const block of text.replace(/```[\s\S]*?```/g, "").split(/\r?\n\s*\r?\n/)) {
    const t = block.trim();
    if (t.length < 40 || /^(?:#|\||[-*+]\s|\d+[.)]\s|<|!\[|\[!|---|>|=)/.test(t)) continue;
    if (/^(?:read|before|working in|contents of)\b.*\b(?:md|handoff)\b/i.test(t)) continue;
    return clean(t);
  }
  return null;
}

const ORDER: Record<string, number> = { readme: 0, instructions: 1, doc: 2, handoff: 3, skill: 4, log: 5 };
/** Words that make a rule a safety limit. The weak words (only, always) are not counted. */
const LIMIT_WORDS = /\b(?:never|must not|do not|don't|read-only|approval|approve|secret|secrets|forbidden|not allowed)\b/gi;
const limitScore = (t: string): number => (t.match(LIMIT_WORDS) ?? []).length;
const SHORT = 240;
const short = (t: string): string => (t.length > SHORT ? `${t.slice(0, SHORT - 3).trimEnd()}...` : t);

export function buildUnderstanding(input: {
  repoName: string;
  docs: LearnedDoc[];
  texts: Map<string, string>;
  rules: LearnedRule[];
  commands: RunCommand[];
  qaMcp: { url: string; source: string } | null;
  screens: LearnedScreen[];
  bundled: LearnedData[];
  flowIdeas: FlowIdea[];
}): Understanding {
  const ordered = [...input.docs].sort((a, b) => (ORDER[a.kind] ?? 9) - (ORDER[b.kind] ?? 9) || a.path.length - b.path.length);
  let whatItIs = "";
  const sources: string[] = [];
  for (const d of ordered) {
    const p = input.texts.has(d.path) ? firstParagraph(input.texts.get(d.path)!) : null;
    if (p) { whatItIs = p; sources.push(d.path); break; }
  }
  if (!whatItIs) whatItIs = `No plain description was found in the docs of ${input.repoName}.`;

  const cmd = input.commands[0];
  const howToRun = cmd
    ? `Start it with \`${cmd.argv.join(" ")}\` (found in ${cmd.source})${input.qaMcp ? `. Its QA MCP is at ${input.qaMcp.url} (found in ${input.qaMcp.source})` : ". No QA MCP address was found in the docs"}.`
    : "No run command was found in the docs or package.json.";
  if (cmd && !sources.includes(cmd.source.split(" ")[0]!)) sources.push(cmd.source.split(" ")[0]!);

  const ranked = input.rules.map((r, i) => ({ r, i, s: limitScore(r.text) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s || a.i - b.i).map((x) => x.r);
  const rulesAndLimits = ranked.slice(0, MAX_UNDERSTANDING_RULES).map((r) => `${short(r.text)} (${r.source})`);
  for (const r of ranked.slice(0, MAX_UNDERSTANDING_RULES)) if (!sources.includes(r.source)) sources.push(r.source);

  const mainFeatures = [
    ...input.screens.slice(0, MAX_UNDERSTANDING_FEATURES).map((s) => `${s.route}${s.words[0] ? `: ${s.words[0]}` : ""}`),
    ...input.bundled.slice(0, 4).map((d) => `${d.items.length} entries in ${d.file}: ${d.items.slice(0, 5).map((i) => i.label).join(", ")}`),
  ];

  const flows = [
    ...input.flowIdeas.map((f) => f.title),
    ...ordered.flatMap((d) => d.headings.filter((h) => /\b(?:flows?|workflow|journey|how .* works|order entry|walkthrough)\b/i.test(h)).slice(0, 1).map((h) => `${h} (${d.path})`)),
  ].slice(0, MAX_UNDERSTANDING_FLOWS);

  const markdown = [
    `## What ${input.repoName} is`, "", whatItIs, "",
    "## How to run it", "", howToRun, "",
    "## Its rules and safety limits", "", ...(rulesAndLimits.length ? rulesAndLimits.map((r) => `- ${r}`) : ["- No rules were found in its instruction files."]), "",
    "## Main features", "", ...(mainFeatures.length ? mainFeatures.map((f) => `- ${f}`) : ["- No screens were found."]), "",
    "## Flows worth testing", "", ...(flows.length ? flows.map((f) => `- ${f}`) : ["- None found."]), "",
    `Built from: ${sources.slice(0, 8).join(", ") || "no document"}.`,
  ].join("\n");
  return { whatItIs, howToRun, rulesAndLimits, mainFeatures, flows, sources, markdown };
}
