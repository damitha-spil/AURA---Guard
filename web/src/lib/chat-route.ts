// Which messages the screen sends to the agent swarm instead of the chat server. Full QA is routed by
// the engine, so anything its detector accepts must reach the chat server. The same detector is used
// here, so the two cannot disagree.
import { detectFullQa } from "../../../engine/src/chat/full-qa-intent.ts";

const ROLE_MENTION = /^@(qa|qe|review|security|api|report|a11y|perf|release|architect|triage|knowledge|custom-[a-z0-9-]+)\b/i;
const MISSION_WORDS = /\b(run mission|audit|probe|crawl|qa )\b/i;

export function isSwarmMission(q: string, o: { withFiles: boolean; slash: string | null; runner: boolean }): boolean {
  if (o.withFiles || (o.slash !== null && o.slash !== "" && o.slash !== "qa") || o.runner) return false;
  if (ROLE_MENTION.test(q)) return true;
  if (detectFullQa(q)) return false;
  return MISSION_WORDS.test(q);
}
