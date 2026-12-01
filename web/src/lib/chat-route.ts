// Which messages the screen sends straight to the agent swarm instead of the chat server.
// Only an explicit @role mention at the start of the message does, and only when the rest reads as an
// instruction. A question ("can you QA something?"), a complaint ("I haven't told you to QA yet") or a short
// yes/no never starts the swarm. Everything else goes to the chat server, which decides what to do and asks
// before it runs anything (engine/src/chat/actions/).
//
// Cause of the old bug: a loose word list matched "QA " anywhere in a message, so a question started the swarm.
import { classifyMessage } from "../../../engine/src/chat/actions/kind.ts";

const ROLE_MENTION = /^@(qa|qe|review|security|api|report|a11y|perf|release|architect|triage|knowledge|custom-[a-z0-9-]+)\b/i;

export function isSwarmMission(q: string, o: { withFiles: boolean; slash: string | null; runner: boolean }): boolean {
  if (o.withFiles || (o.slash !== null && o.slash !== "" && o.slash !== "qa") || o.runner) return false;
  const m = ROLE_MENTION.exec(q.trim());
  if (!m) return false;
  const rest = q.trim().slice(m[0].length).trim();
  // "@qa" alone is a call by name: nothing to decide. Otherwise the words after it must be an instruction.
  if (rest === "") return true;
  const k = classifyMessage(rest).kind;
  return k === "instruction" || k === "other";
}
