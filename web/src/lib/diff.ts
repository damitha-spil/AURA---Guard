// Reads one file's unified patch into lines for the two diff layouts.

export interface DiffLine {
  kind: "hunk" | "add" | "del" | "same" | "meta";
  /** The whole patch line, with its +, - or space marker. */
  text: string;
  oldNo: number | null;
  newNo: number | null;
  /** The part of `text` that differs from its paired line (start, end), for word-level colour. */
  range?: [number, number];
}

/** A pair that shares less than this fraction of its text is shown whole, not word by word. */
const MIN_SHARED = 0.3;

/** Marks what changed inside each removed line and the added line beside it. */
function markWords(lines: DiffLine[]): void {
  for (let i = 0; i < lines.length; ) {
    if (lines[i]!.kind !== "del") { i++; continue; }
    let d = i;
    while (lines[d]?.kind === "del") d++;
    let a = d;
    while (lines[a]?.kind === "add") a++;
    for (let k = 0; k < Math.min(d - i, a - d); k++) {
      const del = lines[i + k]!;
      const add = lines[d + k]!;
      const max = Math.min(del.text.length, add.text.length) - 1;
      let p = 0;
      while (p < max && del.text[1 + p] === add.text[1 + p]) p++;
      let s = 0;
      while (s < max - p && del.text[del.text.length - 1 - s] === add.text[add.text.length - 1 - s]) s++;
      if (max <= 0 || (p + s) / max < MIN_SHARED) continue;
      del.range = [1 + p, del.text.length - s];
      add.range = [1 + p, add.text.length - s];
    }
    i = Math.max(a, i + 1);
  }
}

export function parsePatch(patch: string): DiffLine[] {
  const out: DiffLine[] = [];
  const rows = patch.replace(/\n$/, "").split("\n");
  let oldNo = 0;
  let newNo = 0;
  let inHunk = false;
  for (const text of rows) {
    const hunk = /^@@+ -(\d+)(?:,\d+)? .*?\+(\d+)(?:,\d+)? @@/.exec(text);
    if (hunk) {
      oldNo = Number(hunk[1]);
      newNo = Number(hunk[2]);
      inHunk = true;
      out.push({ kind: "hunk", text, oldNo: null, newNo: null });
    } else if (text.startsWith("diff --git ")) {
      inHunk = false;
    } else if (!inHunk) {
      // File headers repeat the path already shown above the patch.
      if (!/^(index |--- |\+\+\+ )/.test(text) && text) out.push({ kind: "meta", text, oldNo: null, newNo: null });
    } else if (text.startsWith("+")) {
      out.push({ kind: "add", text, oldNo: null, newNo: newNo++ });
    } else if (text.startsWith("-")) {
      out.push({ kind: "del", text, oldNo: oldNo++, newNo: null });
    } else if (text.startsWith("\\")) {
      out.push({ kind: "meta", text, oldNo: null, newNo: null });
    } else {
      out.push({ kind: "same", text, oldNo: oldNo++, newNo: newNo++ });
    }
  }
  markWords(out);
  return out;
}

export type SplitRow = { full: DiffLine } | { left: DiffLine | null; right: DiffLine | null };

/** Side by side: each run of removed lines sits beside the added lines that follow it. */
export function splitRows(lines: DiffLine[]): SplitRow[] {
  const rows: SplitRow[] = [];
  let dels: DiffLine[] = [];
  let adds: DiffLine[] = [];
  const flush = () => {
    for (let i = 0; i < Math.max(dels.length, adds.length); i++) rows.push({ left: dels[i] ?? null, right: adds[i] ?? null });
    dels = [];
    adds = [];
  };
  for (const l of lines) {
    if (l.kind === "del") {
      if (adds.length) flush();
      dels.push(l);
    } else if (l.kind === "add") adds.push(l);
    else {
      flush();
      rows.push(l.kind === "same" ? { left: l, right: l } : { full: l });
    }
  }
  flush();
  return rows;
}
