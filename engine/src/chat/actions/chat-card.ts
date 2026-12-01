// The result cards of chat actions. One plain JSON shape (no functions, no HTML) that is stored with the chat
// message (masked) and drawn by web/src/components/app/action-card.tsx. Keep it small: the screen draws only these
// fields. `view` in a link is an app page id (qa, defects, pulls, followups, health, tools, plugins, runs).

export type CardTone = "good" | "bad" | "warn" | "muted";
export type CardStatus = "proposed" | "running" | "done" | "failed" | "stopped" | "info";

export interface CardFact { label: string; value: string; tone?: CardTone }
export interface CardRow { text: string; detail?: string; tone?: CardTone }
export interface CardLink { label: string; view: string }
export interface CardFileInfo {
  name: string;
  kind: "csv" | "xlsx" | "pdf" | "pptx" | "docx" | "text" | "other";
  /** Where it was saved, written relative to REO's data folder. Never an absolute path. */
  savedAs: string;
  bytes: number;
  /** A short look inside the file, so the chat can show it without opening anything. */
  preview?: { type: "text"; text: string } | { type: "table"; rows: string[][] };
}
export interface CardChart { kind: "bar" | "line" | "pie"; title: string; labels: string[]; series: { name: string; values: number[] }[] }
export interface CardDiagram { title: string; nodes: { id: string; label: string }[]; edges: { from: string; to: string; label?: string }[] }
export interface CardOutput {
  exitCode: number | null;
  /** The last lines, shown first. */
  tail: string[];
  /** Everything kept (capped), shown by "Show all". */
  all: string[];
  truncated: boolean;
}
export interface CardProposal {
  actionId: string;
  inputs: Record<string, unknown>;
  what: string;
  where: string;
  risk: "read" | "runs-app" | "changes-state";
  /** The exact command or script, for a command proposal. */
  command?: string;
  /** What a file change would look like (unified diff, capped). */
  diff?: string;
}

export interface ChatCard {
  kind: string;
  title: string;
  status: CardStatus;
  summary?: string;
  facts?: CardFact[];
  rows?: CardRow[];
  progress?: { done: number; total: number; label: string };
  links?: CardLink[];
  file?: CardFileInfo;
  chart?: CardChart;
  diagram?: CardDiagram;
  output?: CardOutput;
  /** What happened, in plain words. */
  explain?: string;
  /** What to do next. */
  next?: string[];
  proposal?: CardProposal;
  /** A run the card can stop: "lab" (QA Lab) or "command" with its id. */
  stoppable?: { kind: "lab" | "command"; id?: string };
}

export const MAX_CARD_ROWS = 40;
export const MAX_CARD_TEXT = 300;
export const clip = (s: string, n = MAX_CARD_TEXT): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
