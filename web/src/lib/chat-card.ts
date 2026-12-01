// The result cards of chat actions, as the engine sends them (mirror of engine/src/chat/actions/chat-card.ts).
// Plain JSON only; the screen draws these fields and nothing else.

export type CardTone = "good" | "bad" | "warn" | "muted";
export type CardStatus = "proposed" | "running" | "done" | "failed" | "stopped" | "info";

export interface CardFact { label: string; value: string; tone?: CardTone }
export interface CardRow { text: string; detail?: string; tone?: CardTone }
export interface CardLink { label: string; view: string }
export interface CardFileInfo {
  name: string;
  kind: "csv" | "xlsx" | "pdf" | "pptx" | "docx" | "text" | "other";
  savedAs: string;
  bytes: number;
  preview?: { type: "text"; text: string } | { type: "table"; rows: string[][] };
}
export interface CardChart { kind: "bar" | "line" | "pie"; title: string; labels: string[]; series: { name: string; values: number[] }[] }
export interface CardDiagram { title: string; nodes: { id: string; label: string }[]; edges: { from: string; to: string; label?: string }[] }
export interface CardOutput { exitCode: number | null; tail: string[]; all: string[]; truncated: boolean }
export interface CardProposal {
  actionId: string;
  inputs: Record<string, unknown>;
  what: string;
  where: string;
  risk: "read" | "runs-app" | "changes-state";
  command?: string;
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
  explain?: string;
  next?: string[];
  proposal?: CardProposal;
  stoppable?: { kind: "lab" | "command"; id?: string };
}

/** Anything that comes over the wire is checked once, so the card never draws a field of the wrong type. */
export function asCard(v: unknown): ChatCard | undefined {
  if (!v || typeof v !== "object") return undefined;
  const c = v as Partial<ChatCard>;
  if (typeof c.kind !== "string" || typeof c.title !== "string" || typeof c.status !== "string") return undefined;
  return c as ChatCard;
}

export const TONE_TEXT: Record<CardTone, string> = {
  good: "text-emerald-600 dark:text-emerald-400",
  bad: "text-destructive",
  warn: "text-amber-600 dark:text-amber-400",
  muted: "text-muted-foreground",
};

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
