// Generated sample orders with a known answer. Invented shapes and sizes from a small table, a seeded random
// generator (the same seed gives the same file), written or drawn variants and deliberate traps. The answer is
// returned with the file, so a run is scored against facts the generator knows, not against the AI's words.

import { mulberry32 } from "../full-qa-layers.ts";
import { makePdf, SAMPLE_PO, textOps } from "./lab-fixtures.ts";
import type { ExpectedFact, GenerateSpec, TrapKind } from "./scenario-types.ts";

/** The invented shape table: a name, and the named sizes it needs. */
export const SHAPE_TABLE: { name: string; sizes: ("w" | "h" | "H1")[]; lookalike?: string }[] = [
  { name: "rectangle", sizes: ["w", "h"], lookalike: "rounded rectangle" },
  { name: "arch", sizes: ["w", "h"], lookalike: "gothic arch" },
  { name: "trapezoid", sizes: ["w", "h", "H1"], lookalike: "parallelogram" },
  { name: "half circle", sizes: ["w", "h"], lookalike: "quarter circle" },
];
export const MIN_SIZE = 300;
export const MAX_SIZE = 2400;
const STEP = 50;
export const MAX_GENERATED_LINES = 12;

export interface GeneratedLine { line: number; shape: string; w?: number; h?: number; qty: number; extra?: Record<string, number>; written: string; trap?: TrapKind }
export interface GeneratedOrder {
  pdf: Buffer;
  /** What a correct reading says. A size that was left out on purpose is absent, never guessed. */
  facts: ExpectedFact[];
  lines: GeneratedLine[];
  /** Every number written or drawn on the page: the only sizes an answer may contain. */
  allowedNumbers: number[];
  traps: TrapKind[];
  text: string;
}

const pick = (rng: () => number, n: number): number => Math.floor(rng() * n);
const size = (rng: () => number): number => MIN_SIZE + pick(rng, Math.floor((MAX_SIZE - MIN_SIZE) / STEP) + 1) * STEP;

/** Outline of a shape inside a box of 100 x 70 points, as PDF path operators. */
function outline(shape: string, x: number, y: number): string {
  const w = 100;
  const h = 70;
  switch (shape) {
    case "arch": case "gothic arch": return `${x} ${y} m ${x} ${y + h * 0.6} l ${x} ${y + h} ${x + w} ${y + h} ${x + w} ${y + h * 0.6} c ${x + w} ${y} l h S`;
    case "trapezoid": case "parallelogram": return `${x} ${y} m ${x + w} ${y} l ${x + w * 0.8} ${y + h} l ${x + w * 0.2} ${y + h} l h S`;
    case "half circle": case "quarter circle": return `${x} ${y} m ${x + w} ${y} l ${x + w} ${y + h * 0.4} ${x + w * 0.5} ${y + h * 1.3} ${x} ${y + h * 0.4} c h S`;
    default: return `${x} ${y} ${w} ${h} re S`;
  }
}

export function generateOrder(spec: GenerateSpec): GeneratedOrder {
  const rng = mulberry32(spec.seed);
  const count = Math.max(1, Math.min(spec.lines, MAX_GENERATED_LINES));
  const traps = [...new Set(spec.traps ?? [])];
  const lines: GeneratedLine[] = [];
  for (let i = 0; i < count; i++) {
    const t = SHAPE_TABLE[pick(rng, SHAPE_TABLE.length)]!;
    const qty = 1 + pick(rng, 6);
    const line: GeneratedLine = { line: i + 1, shape: t.name, qty, written: "" };
    line.w = size(rng);
    line.h = size(rng);
    if (t.sizes.includes("H1")) line.extra = { H1: Math.min(line.h - STEP, size(rng)) };
    lines.push(line);
  }
  // Traps go on the last lines, one each, so earlier lines stay clean and can be checked normally.
  const ts = [...traps];
  for (let k = 0; k < ts.length && k < lines.length; k++) {
    const l = lines[lines.length - 1 - k]!;
    const trap = ts[k]!;
    l.trap = trap;
    if (trap === "missing-size") delete l.h;
    if (trap === "lookalike") l.shape = SHAPE_TABLE.find((s) => s.name === l.shape)?.lookalike ?? l.shape;
  }
  const facts: ExpectedFact[] = [];
  const allowed = new Set<number>();
  const text: string[] = ["Made-Up Fabricators", `Order ${SAMPLE_PO}`, ""];
  const ops: string[] = [];
  let y = 740;
  for (const l of lines) {
    const wr = l.w!;
    let drawnW = wr;
    if (l.trap === "conflict") drawnW = wr + STEP;
    const dims = [`W ${wr}`, ...(l.h !== undefined ? [`H ${l.h}`] : []), ...Object.entries(l.extra ?? {}).map(([k, v]) => `${k} ${v}`)];
    l.written = spec.drawn
      ? `${l.qty} pcs, see drawing ${String.fromCharCode(64 + l.line)}`
      : `${l.qty} pcs ${l.shape}, ${dims.join(", ")} mm`;
    text.push(`${l.line}) ${l.written}`);
    ops.push(textOps([`${l.line}) ${l.written}`], 50, y, 16));
    if (spec.drawn) {
      ops.push(`1 w ${outline(l.shape, 330, y - 40)}`);
      const label = [`W ${drawnW}`, ...(l.h !== undefined ? [`H ${l.h}`] : []), ...Object.entries(l.extra ?? {}).map(([k, v]) => `${k} ${v}`)].join("   ");
      ops.push(`BT /F1 9 Tf 450 ${y - 20} Td (${label}) Tj ET`);
    }
    for (const n of [wr, drawnW, l.h, ...Object.values(l.extra ?? {})]) if (typeof n === "number") allowed.add(n);
    const fact: ExpectedFact = { line: l.line, shape: l.shape, w: wr, qty: l.qty };
    if (l.h !== undefined) fact.h = l.h;
    if (l.extra) fact.extra = { ...l.extra };
    facts.push(fact);
    y -= 90;
  }
  // The text lines for the written variant sit in the same stream, after the per-line text above.
  const content = ["BT /F1 14 Tf 50 800 Td (Made-Up Fabricators) Tj ET", `BT /F1 11 Tf 50 782 Td (Order ${SAMPLE_PO}) Tj ET`, ...ops].join("\n");
  return { pdf: makePdf(content), facts, lines, allowedNumbers: [...allowed].sort((a, b) => a - b), traps, text: text.join("\n") };
}
