// Test coverage reports in, data out: LCOV and Cobertura XML. Pure: no I/O.
// Input is untrusted. Damaged or unknown data is never reported as 0% or 100%:
// the total percentage is only given when the whole report was read cleanly.

export type CoverageStatus = "measured" | "partial" | "not_measured";

export type CoverageFile = { file: string; found: number; hit: number; pct: number };

export type CoverageInput = { path: string; text: string };

export type CoverageResult = {
  status: CoverageStatus;
  linesFound: number;
  linesHit: number;
  pct: number | null;
  files: CoverageFile[];
  notes: string[];
};

// Largest report read, in characters. Reason: bounds memory on a small PC.
const MAX_REPORT_CHARS = 20_000_000;
// Most reports read in one call. Reason: bounds the work.
const MAX_REPORTS = 32;
// Most distinct (file, line) entries across all reports. Reason: bounds memory for huge reports.
const MAX_LINE_ENTRIES = 2_000_000;
// Most distinct source files across all reports. Reason: bounds memory and the output list.
const MAX_SOURCE_FILES = 20_000;
// Most files listed, worst first. Reason: keeps the response short; totals still cover every file.
const MAX_REPORTED_FILES = 200;
// Longest source path kept; a longer path keeps its last characters. Reason: keeps labels short.
const MAX_PATH_CHARS = 256;
// Largest count accepted for lines or hits. Reason: above this JavaScript numbers are not exact.
const MAX_COUNT = Number.MAX_SAFE_INTEGER;
// Longest XML attribute value read. Reason: stops one huge attribute from making the scan slow.
const MAX_ATTRIBUTE_CHARS = 4_096;
// Most notes returned. Reason: keeps the report short.
const MAX_NOTES = 20;
const OVERFLOW_NOTE = "More notes were omitted to keep the report short.";
const SUMMARY_KEY = "(report total)";
const ENTITIES = new Map<string, string>([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", "\""],
  ["apos", "'"],
]);

type FileData = {
  lines: Map<number, number>;
  summaryFound: number;
  summaryHit: number;
  hasSummary: boolean;
};

type Budget = { lineEntries: number; sourceFiles: number; capped: boolean };

type ReportParse = {
  ok: boolean;
  damaged: boolean;
  notes: string[];
  files: Map<string, FileData>;
};

type OpenRecord = { fd: FileData | null; found: number | null; hit: number | null };

type TagInfo = { name: string; attrs: Map<string, string>; selfClosing: boolean; end: number };

export function readCoverage(files: CoverageInput[]): CoverageResult {
  if (files.length === 0) {
    return { status: "not_measured", linesFound: 0, linesHit: 0, pct: null, files: [], notes: ["No coverage report was given."] };
  }

  const notes: string[] = [];
  const budget: Budget = { lineEntries: 0, sourceFiles: 0, capped: false };
  const merged = new Map<string, FileData>();
  let usable = 0;
  let failed = 0;
  let damaged = 0;
  let omitted = 0;

  for (const [index, input] of files.entries()) {
    if (index >= MAX_REPORTS) {
      omitted++;
      continue;
    }
    const label = `coverage file ${index + 1}`;
    if (typeof input.text !== "string" || input.text.length === 0 || input.text.length > MAX_REPORT_CHARS) {
      failed++;
      addNote(notes, `${label} is empty, too large or not text, so it was not read.`);
      continue;
    }
    const kind = sniff(input.text);
    if (kind === null) {
      failed++;
      addNote(notes, `${label} is not LCOV or Cobertura XML.`);
      continue;
    }
    const parsed = kind === "lcov" ? parseLcov(input.text, budget) : parseCobertura(input.text, budget);
    for (const note of parsed.notes) addNote(notes, `${label}: ${note}`);
    if (!parsed.ok) {
      failed++;
      continue;
    }
    usable++;
    if (parsed.damaged) damaged++;
    mergeInto(merged, parsed.files);
  }

  if (usable === 0) addNote(notes, "No coverage report could be read.");
  if (omitted > 0) addNote(notes, `Only the first ${MAX_REPORTS} coverage reports were read.`);
  if (budget.capped) addNote(notes, "The line or file limit was reached; later data was not counted.");

  const rows = collectRows(merged);
  let linesFound = 0;
  let linesHit = 0;
  for (const row of rows) {
    linesFound += row.found;
    linesHit += row.hit;
  }

  let status: CoverageStatus;
  if (usable === 0 || linesFound === 0) status = "not_measured";
  else if (failed > 0 || damaged > 0 || omitted > 0 || budget.capped) status = "partial";
  else status = "measured";

  if (usable > 0 && linesFound === 0) addNote(notes, "No instrumented lines were found in the coverage reports.");

  const sorted = [...rows].sort((a, b) => a.pct - b.pct || b.found - a.found || compareText(a.key, b.key));
  if (sorted.length > MAX_REPORTED_FILES) {
    addNote(notes, `${sorted.length - MAX_REPORTED_FILES} more files are not listed; the totals include them.`);
  }
  const labelCounts = new Map<string, number>();
  const listed: CoverageFile[] = sorted.slice(0, MAX_REPORTED_FILES).map((row) => {
    const base = reduceLabel(row.key);
    const count = (labelCounts.get(base) ?? 0) + 1;
    labelCounts.set(base, count);
    return { file: count > 1 ? `${base} (${count})` : base, found: row.found, hit: row.hit, pct: row.pct };
  });

  return {
    status,
    linesFound,
    linesHit,
    pct: status === "measured" ? roundPct(linesHit, linesFound) : null,
    files: listed,
    notes,
  };
}

// ---------- format detection ----------

function sniff(text: string): "lcov" | "cobertura" | null {
  const head = text.replace(/^﻿/, "").trimStart();
  if (head.startsWith("<")) return head.includes("<coverage") ? "cobertura" : null;
  return text.split(/\r?\n/).some((line) => line.trimStart().startsWith("SF:")) ? "lcov" : null;
}

// ---------- LCOV ----------

// Per-line DA records are preferred. A file with only LF/LH summary lines uses those.
// Duplicate records for one file merge by line, taking the larger hit count.
function parseLcov(text: string, budget: Budget): ReportParse {
  const parse = newParse();
  let record: OpenRecord | null = null;
  let records = 0;

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("SF:")) {
      record = closeRecord(parse, record);
      records++;
      record = { fd: takeFile(parse, budget, normalisePath(line.slice(3))), found: null, hit: null };
    } else if (line === "end_of_record") {
      record = closeRecord(parse, record);
    } else if (line.startsWith("DA:")) {
      if (record === null) {
        parse.damaged = true;
        addNote(parse.notes, "a DA line is outside a record");
        continue;
      }
      const parts = line.slice(3).split(",");
      const lineNo = parts.length >= 2 ? parseCount(parts[0]) : null;
      const hits = parts.length >= 2 && parts.length <= 3 ? parseCount(parts[1]) : null;
      if (lineNo === null || hits === null) {
        parse.damaged = true;
        addNote(parse.notes, "a DA line is not valid and was skipped");
        continue;
      }
      if (record.fd !== null) addLine(parse, budget, record.fd, lineNo, hits);
    } else if (line.startsWith("LF:") || line.startsWith("LH:")) {
      if (record === null) {
        parse.damaged = true;
        addNote(parse.notes, "a summary line is outside a record");
        continue;
      }
      const value = parseCount(line.slice(3));
      if (value === null) {
        parse.damaged = true;
        addNote(parse.notes, "a summary line is not valid and was skipped");
        continue;
      }
      if (line.startsWith("LF:")) record.found = value;
      else record.hit = value;
    }
  }

  if (record !== null) {
    parse.damaged = true;
    addNote(parse.notes, "the last record has no end_of_record line");
    record = closeRecord(parse, record);
  }
  if (records === 0) {
    addNote(parse.notes, "no SF records were found");
    return parse;
  }
  parse.ok = true;
  return parse;
}

function closeRecord(parse: ReportParse, record: OpenRecord | null): null {
  if (record === null) return null;
  if (record.fd !== null && record.found !== null && record.hit !== null) {
    if (record.hit > record.found) {
      parse.damaged = true;
      addNote(parse.notes, "a record has more hit lines than found lines and was skipped");
    } else {
      record.fd.summaryFound = Math.max(record.fd.summaryFound, record.found);
      record.fd.summaryHit = Math.max(record.fd.summaryHit, record.hit);
      record.fd.hasSummary = true;
    }
  } else if (record.found !== null || record.hit !== null) {
    parse.damaged = true;
    addNote(parse.notes, "a record has only one of the LF and LH summary lines");
  }
  return null;
}

// ---------- Cobertura XML ----------

// A small linear scanner. It reads tags, attributes, comments and CDATA. It refuses
// DOCTYPE and entity declarations outright, so no entity expansion can happen.
function parseCobertura(text: string, budget: Budget): ReportParse {
  const parse = newParse();
  const lower = text.toLowerCase();
  if (lower.includes("<!doctype") || lower.includes("<!entity")) {
    addNote(parse.notes, "DTD or entity declarations are not allowed, so the report was not read");
    return parse;
  }

  let pos = 0;
  let inClass: FileData | null = null;
  let sawRoot = false;
  let sawLines = false;
  let rootValid: number | null = null;
  let rootCovered: number | null = null;

  while (pos < text.length) {
    const lt = text.indexOf("<", pos);
    if (lt === -1) break;
    const next = text.charAt(lt + 1);

    if (text.startsWith("<!--", lt)) {
      const end = text.indexOf("-->", lt + 4);
      if (end === -1) return parse;
      pos = end + 3;
      continue;
    }
    if (text.startsWith("<![CDATA[", lt)) {
      const end = text.indexOf("]]>", lt);
      if (end === -1) return parse;
      pos = end + 3;
      continue;
    }
    if (next === "?") {
      const end = text.indexOf("?>", lt + 2);
      if (end === -1) return parse;
      pos = end + 2;
      continue;
    }
    if (next === "!") {
      const end = text.indexOf(">", lt + 2);
      if (end === -1) return parse;
      pos = end + 1;
      continue;
    }
    if (next === "/") {
      const end = text.indexOf(">", lt + 2);
      if (end === -1) return parse;
      if (text.slice(lt + 2, end).trim() === "class") inClass = null;
      pos = end + 1;
      continue;
    }

    const tag = readTag(text, lt);
    if (tag === null) return parse;
    pos = tag.end;

    if (tag.name === "coverage") {
      sawRoot = true;
      rootValid = parseCount(tag.attrs.get("lines-valid"));
      rootCovered = parseCount(tag.attrs.get("lines-covered"));
    } else if (tag.name === "class") {
      const filename = tag.attrs.get("filename");
      if (filename === undefined || filename.trim() === "") {
        parse.damaged = true;
        addNote(parse.notes, "a class has no filename and its lines were skipped");
        inClass = null;
      } else {
        inClass = takeFile(parse, budget, normalisePath(filename));
      }
      if (tag.selfClosing) inClass = null;
    } else if (tag.name === "line" && inClass !== null) {
      sawLines = true;
      const lineNo = parseCount(tag.attrs.get("number"));
      const hits = parseCount(tag.attrs.get("hits"));
      if (lineNo === null || hits === null) {
        parse.damaged = true;
        addNote(parse.notes, "a line element is not valid and was skipped");
      } else {
        addLine(parse, budget, inClass, lineNo, hits);
      }
    }
  }

  if (!sawRoot) {
    addNote(parse.notes, "it is not a Cobertura coverage report");
    return parse;
  }
  if (!sawLines) {
    // Some reports only give report-wide totals. They are used only when there are
    // no per-line records, so nothing is counted twice.
    if (rootValid !== null && rootCovered !== null && rootCovered <= rootValid) {
      const fd = takeFile(parse, budget, SUMMARY_KEY);
      if (fd !== null) {
        fd.summaryFound = rootValid;
        fd.summaryHit = rootCovered;
        fd.hasSummary = true;
      }
    } else {
      parse.damaged = true;
      addNote(parse.notes, "it has no usable line or total data");
    }
  }
  parse.ok = true;
  return parse;
}

function readTag(text: string, start: number): TagInfo | null {
  let p = start + 1;
  const nameStart = p;
  while (p < text.length && !isSpace(text.charAt(p)) && text.charAt(p) !== "/" && text.charAt(p) !== ">") p++;
  const name = text.slice(nameStart, p);
  if (name === "") return null;
  const attrs = new Map<string, string>();
  for (;;) {
    p = skipSpace(text, p);
    const ch = text.charAt(p);
    if (ch === "") return null;
    if (ch === ">") return { name, attrs, selfClosing: false, end: p + 1 };
    if (ch === "/") {
      return text.charAt(p + 1) === ">" ? { name, attrs, selfClosing: true, end: p + 2 } : null;
    }
    const attrStart = p;
    while (p < text.length && !isSpace(text.charAt(p)) && "=/>".indexOf(text.charAt(p)) === -1) p++;
    const attrName = text.slice(attrStart, p);
    if (attrName === "") return null;
    p = skipSpace(text, p);
    if (text.charAt(p) !== "=") return null;
    p = skipSpace(text, p + 1);
    const quote = text.charAt(p);
    if (quote !== "\"" && quote !== "'") return null;
    const close = text.indexOf(quote, p + 1);
    if (close === -1 || close - p > MAX_ATTRIBUTE_CHARS) return null;
    attrs.set(attrName, decodeEntities(text.slice(p + 1, close)));
    p = close + 1;
  }
}

function isSpace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r";
}

function skipSpace(text: string, from: number): number {
  let p = from;
  while (p < text.length && isSpace(text.charAt(p))) p++;
  return p;
}

function decodeEntities(value: string): string {
  if (!value.includes("&")) return value;
  return value.replace(/&(amp|lt|gt|quot|apos);/g, (_match, name: string) => ENTITIES.get(name) ?? "");
}

// ---------- shared helpers ----------

function newParse(): ReportParse {
  return { ok: false, damaged: false, notes: [], files: new Map<string, FileData>() };
}

function takeFile(parse: ReportParse, budget: Budget, key: string): FileData | null {
  const existing = parse.files.get(key);
  if (existing !== undefined) return existing;
  if (budget.sourceFiles >= MAX_SOURCE_FILES) {
    budget.capped = true;
    parse.damaged = true;
    return null;
  }
  budget.sourceFiles++;
  const created: FileData = { lines: new Map<number, number>(), summaryFound: 0, summaryHit: 0, hasSummary: false };
  parse.files.set(key, created);
  return created;
}

function addLine(parse: ReportParse, budget: Budget, fd: FileData, line: number, hits: number): void {
  const previous = fd.lines.get(line);
  if (previous !== undefined) {
    if (hits > previous) fd.lines.set(line, hits);
    return;
  }
  if (budget.lineEntries >= MAX_LINE_ENTRIES) {
    budget.capped = true;
    parse.damaged = true;
    return;
  }
  budget.lineEntries++;
  fd.lines.set(line, hits);
}

function parseCount(value: string | undefined): number | null {
  if (value === undefined || !/^\d{1,16}$/.test(value)) return null;
  const n = Number(value);
  return n <= MAX_COUNT ? n : null;
}

function mergeInto(target: Map<string, FileData>, source: Map<string, FileData>): void {
  for (const [key, fd] of source) {
    let into = target.get(key);
    if (into === undefined) {
      into = { lines: new Map<number, number>(), summaryFound: 0, summaryHit: 0, hasSummary: false };
      target.set(key, into);
    }
    for (const [lineNo, hits] of fd.lines) {
      const previous = into.lines.get(lineNo);
      if (previous === undefined || hits > previous) into.lines.set(lineNo, hits);
    }
    into.summaryFound = Math.max(into.summaryFound, fd.summaryFound);
    into.summaryHit = Math.max(into.summaryHit, fd.summaryHit);
    into.hasSummary = into.hasSummary || fd.hasSummary;
  }
}

type Row = { key: string; found: number; hit: number; pct: number };

function collectRows(merged: Map<string, FileData>): Row[] {
  const rows: Row[] = [];
  for (const [key, fd] of merged) {
    let found: number;
    let hit = 0;
    if (fd.lines.size > 0) {
      found = fd.lines.size;
      for (const hits of fd.lines.values()) {
        if (hits > 0) hit++;
      }
    } else {
      found = fd.summaryFound;
      hit = fd.summaryHit;
    }
    if (found === 0) continue;
    rows.push({ key, found, hit, pct: roundPct(hit, found) });
  }
  return rows;
}

function normalisePath(raw: string): string {
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/\\/g, "/")
    .trim()
    .replace(/^\.\//, "");
  const bounded = cleaned.length > MAX_PATH_CHARS ? cleaned.slice(cleaned.length - MAX_PATH_CHARS) : cleaned;
  return bounded === "" ? "(unnamed)" : bounded;
}

// Absolute paths and paths with ".." are shown by their file name only, so the
// owner's folder layout is never printed.
function reduceLabel(key: string): string {
  const absolute = key.startsWith("/") || /^[A-Za-z]:\//.test(key);
  const segments = key.split("/");
  if (absolute || segments.includes("..")) {
    const last = segments.filter((segment) => segment !== "").pop();
    return last ?? "(unnamed)";
  }
  return key;
}

function roundPct(hit: number, found: number): number {
  return Math.round((hit / found) * 10000) / 100;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function addNote(notes: string[], text: string): void {
  if (notes.length < MAX_NOTES) {
    notes.push(text);
    return;
  }
  notes[MAX_NOTES - 1] = OVERFLOW_NOTE;
}
