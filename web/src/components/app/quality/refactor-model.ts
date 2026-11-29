// Rules for the Refactor tab: which saved functions and duplicated blocks are candidates, what the lists may
// honestly claim, and the CLI command shown for a suggested diff. Pure functions with no imports at run time,
// so the engine's test can load this file by path.
import type { CodeMetrics, DuplicateBlock, FunctionMetric, Section } from "../../../lib/code-quality-types";

/**
 * Same numbers as CYCLOMATIC_LIMIT and LONG_FUNCTION_LINES in engine/src/quality/metrics.ts. The saved
 * snapshot does not carry the limits, so the screen keeps a copy; quality-refactor-web.test.ts checks it.
 */
export const COMPLEX_OVER = 15;
export const LONG_OVER = 80;

/** Same numbers as MAX_FUNCTIONS_REPORTED and MAX_DUPLICATE_BLOCKS_REPORTED in the engine. The counts are not capped. */
export const FUNCTIONS_SHOWN = 50;
export const DUPLICATES_SHOWN = 20;

export interface RefactorView {
  /** True when the code figures exist (measured or partial). When false, no list may be read as a result. */
  usable: boolean;
  /** Functions over COMPLEX_OVER, worst first, from the saved list. */
  complex: FunctionMetric[];
  /** Functions over LONG_OVER lines, longest first, from the saved list. */
  long: FunctionMetric[];
  /** Duplicated blocks from the saved list, largest first. */
  duplicates: DuplicateBlock[];
  /** The engine's counts over every function it measured, not only the saved list. */
  complexCount: number;
  longCount: number;
  duplicatedLines: number;
  duplicatedPct: number | null;
  /** The saved function list is shorter than the functions found, so a long function may be missing from it. */
  functionsCapped: boolean;
  /** The saved duplicate list is full, so more blocks may exist than are shown. */
  duplicatesCapped: boolean;
}

export function refactorView(section: Pick<Section<CodeMetrics>, "status" | "value">): RefactorView {
  const m = section.value;
  const usable = (section.status === "measured" || section.status === "partial") && m !== null && m !== undefined;
  if (!usable || !m) {
    return {
      usable: false,
      complex: [],
      long: [],
      duplicates: [],
      complexCount: 0,
      longCount: 0,
      duplicatedLines: 0,
      duplicatedPct: null,
      functionsCapped: false,
      duplicatesCapped: false,
    };
  }
  const fns = m.functions ?? [];
  const complex = fns.filter((f) => f.cyclomatic > COMPLEX_OVER).sort((a, b) => b.cyclomatic - a.cyclomatic || b.lines - a.lines);
  const long = fns.filter((f) => f.lines > LONG_OVER).sort((a, b) => b.lines - a.lines || b.cyclomatic - a.cyclomatic);
  const duplicates = m.duplicates ?? [];
  return {
    usable: true,
    complex,
    long,
    duplicates,
    complexCount: m.complexOver,
    longCount: m.longOver,
    duplicatedLines: m.duplicatedLines,
    duplicatedPct: m.duplicatedPct,
    functionsCapped: (m.functionCount ?? fns.length) > fns.length,
    duplicatesCapped: duplicates.length >= DUPLICATES_SHOWN,
  };
}

/**
 * The sentence shown when a list has no rows. An empty list is never "clean": it says what was measured,
 * and a partial result says that some code was not fully measured. `count` is the engine's full count: when it
 * is above zero, the saved list is only a part of the findings and the list says so instead of "none".
 */
export function emptyListText(
  what: string,
  v: RefactorView,
  status: "measured" | "partial" | "not_measured" | "failed",
  count: number,
): string {
  if (!v.usable) return `${what}: not measured. The reasons are shown above.`;
  if (count > 0) return `Found in the measured code, but the saved list has no row for them. See the note below.`;
  if (status === "partial") {
    return `None found in the code that was measured. Some code was not fully measured, so this does not show that ${what.toLowerCase()} are absent.`;
  }
  return `None found in the measured files. This is a measurement, not a review.`;
}

/** Text for a list that the saved scan cut short. Counts above the list still cover everything. */
export function cappedText(v: RefactorView): string | null {
  const parts: string[] = [];
  if (v.functionsCapped) {
    parts.push(
      `The saved function list holds only the ${FUNCTIONS_SHOWN} most complex functions, so a long function that is not complex may be missing from it. The counts cover all functions.`,
    );
  }
  if (v.duplicatesCapped) parts.push(`The saved duplicate list shows the ${DUPLICATES_SHOWN} largest blocks; more may exist.`);
  return parts.length ? parts.join(" ") : null;
}

/** A shell argument: plain words stay as they are; anything else is wrapped in double quotes. */
export function shellArg(value: string): string {
  if (/^[A-Za-z0-9._/-]+$/.test(value)) return value;
  return `"${value.replace(/"/g, '\\"')}"`;
}

/** The CLI command for a suggested refactor diff. Repository and path are shown as placeholders when unknown. */
export function refactorCommand(repoId: string | null, path: string | null): string {
  const repo = repoId ? shellArg(repoId) : "<repo>";
  const file = path ? shellArg(path) : "<path>";
  return `npm run guard -- refactor ${repo} ${file}`;
}

/** The first file the lists point at, used to fill the command. Null when no list has a row. */
export function firstCandidatePath(v: RefactorView): string | null {
  return v.complex[0]?.file ?? v.long[0]?.file ?? v.duplicates[0]?.places[0]?.file ?? null;
}
