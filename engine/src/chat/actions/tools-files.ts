// Chat tools, group "files": list_dir, read_file, read_document, search_files, write_file, patch.
// Workspace = the repos registered in REO and the vault (read only), REO's scratch folder (read and write) and the
// reports folder (read). A registered repo is never written: that is refused outright, not offered for confirmation.
// File and document text is untrusted data: secrets are redacted and the text is marked before a model sees it.

import { createHash } from "node:crypto";
import { closeSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, relative } from "node:path";
import { maskOutgoing } from "../../mask/mask.ts";
import { fileRoots, isSecretPath, MAX_ENTRIES, MAX_FILE_BYTES, MAX_MATCHES, MAX_SEARCH_FILES, SEARCH_TIMEOUT_MS } from "../../tools/native/files.ts";
import { redactSecrets, truncate } from "../../tools/native/common.ts";
import { extractText } from "../attachments.ts";
import { UNTRUSTED_MARK } from "../prompt.ts";
import type { ChatCard } from "./chat-card.ts";
import type { ToolCtx, ToolDef, ToolPreview, ToolResult } from "./tool-types.ts";
import { argBool, argRequired, argText, ToolRefusal } from "./tool-types.ts";
import { REPORTS_ID, resolveWorkspacePath, SCRATCH_ID, workspaceNames } from "./workspace.ts";
import type { Resolved } from "./workspace.ts";
import JSZip from "jszip";

/** Largest file the document reader opens (the file itself, before any unzipping). */
export const MAX_DOC_BYTES = 10 * 1024 * 1024;
/** A zipped document may not inflate past this (a zip bomb stops here). */
export const MAX_UNZIPPED_BYTES = 30 * 1024 * 1024;
/** Characters of a document given back in one call. */
export const MAX_DOC_CHARS = 12_000;
export const MAX_SHEET_ROWS = 200;
export const MAX_SHEET_COLS = 40;
export const MAX_WRITE_BYTES = 1024 * 1024;
export const MAX_DIFF_CHARS = 6_000;
const MAX_REGEX_CHARS = 200;
const MAX_GLOB_CHARS = 200;
const MAX_LINE_SCAN = 1_000;
/** Same list as the native search: folders that are never searched. */
const SKIP_DIRS = new Set([".git", "node_modules", "target", "dist", "bin", "obj", ".venv", "__pycache__", ".artifacts"]);
const MAX_DEPTH = 25;

const untrusted = (shown: string, text: string): string => `${UNTRUSTED_MARK} ${shown}\n${text}`;
const relToData = (ctx: ToolCtx, full: string): string => {
  const r = relative(ctx.cfg.dataDir, full).replace(/\\/g, "/");
  return r.startsWith("..") || /^[a-z]:/i.test(r) ? basename(full) : r;
};

function looksBinary(buf: Buffer): boolean {
  return buf.subarray(0, 8000).includes(0);
}

function readHead(full: string, max: number): Buffer {
  const st = statSync(full);
  const buf = Buffer.alloc(Math.min(st.size, max));
  const fd = openSync(full, "r");
  let n = 0;
  try { n = readSync(fd, buf, 0, buf.length, 0); } finally { closeSync(fd); }
  return buf.subarray(0, n);
}

// ---------- list_dir ----------

const listDirTool: ToolDef = {
  id: "list_dir", group: "files", title: "List a folder",
  description: "Lists the files and folders in a repo, the vault, or REO's scratch or reports folder.",
  more: `Paths are written <name>/folder, for example scratch/notes. Names: your registered repos, vault, ${SCRATCH_ID}, ${REPORTS_ID}. An empty path lists the names. Secret files and folders are left out; up to ${MAX_ENTRIES} entries are shown.`,
  inputs: [{ name: "path", type: "text", required: false, about: "<name>/folder. Empty lists the names you can use." }],
  risk: "read", confirm: false,
  async run(args, ctx): Promise<ToolResult> {
    const input = argText(args, "path", 400).trim();
    if (!input) return { ok: true, text: workspaceNames(ctx.cfg).map((n) => `${n}/`).join("\n") };
    const r = resolveWorkspacePath(ctx, input);
    if (!statSync(r.full).isDirectory()) throw new ToolRefusal("That is a file. Use read_file for it.");
    const names = readdirSync(r.full, { withFileTypes: true })
      .filter((e) => !isSecretPath(e.name))
      .map((e) => e.name + (e.isDirectory() ? "/" : e.isSymbolicLink() ? " (link)" : ""))
      .sort();
    if (!names.length) return { ok: true, text: "(empty)" };
    const more = names.length > MAX_ENTRIES ? `\n... and ${names.length - MAX_ENTRIES} more` : "";
    return { ok: true, text: truncate(names.slice(0, MAX_ENTRIES).join("\n") + more) };
  },
};

// ---------- read_file ----------

const readFileTool: ToolDef = {
  id: "read_file", group: "files", title: "Read a text file",
  description: "Reads a text file from a repo, the vault, or REO's scratch or reports folder.",
  more: `Only the first ${MAX_FILE_BYTES / (1024 * 1024)} MB is read and the answer is cut at about 8,000 characters. Binary files are refused (use read_document for Excel, Word, PDF). Secret files are refused and secret-looking values are replaced before the text is shown.`,
  inputs: [{ name: "path", type: "text", required: true, about: "<name>/folder/file" }],
  risk: "read", confirm: false,
  async run(args, ctx): Promise<ToolResult> {
    const r = resolveWorkspacePath(ctx, argRequired(args, "path", 400));
    if (!statSync(r.full).isFile()) throw new ToolRefusal("That is not a file. Use list_dir for a folder.");
    const data = readHead(r.full, MAX_FILE_BYTES);
    if (looksBinary(data)) throw new ToolRefusal("This is a binary file. Use read_document for Excel, Word or PDF files.");
    return { ok: true, text: untrusted(r.shown, truncate(redactSecrets(data.toString("utf8")))) };
  },
};

// ---------- read_document ----------

export type DocKind = "csv" | "xlsx" | "ods" | "docx" | "pdf" | "text" | "other";
export interface DocContent { kind: DocKind; text: string; rows?: string[][]; note?: string }

/** A small CSV reader: quotes, doubled quotes, commas and semicolons, CRLF. */
export function parseCsv(text: string, maxRows = MAX_SHEET_ROWS): string[][] {
  const first = text.split(/\r?\n/, 1)[0] ?? "";
  const sep = (first.match(/;/g)?.length ?? 0) > (first.match(/,/g)?.length ?? 0) ? ";" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length && rows.length < maxRows; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += ch;
    } else if (ch === '"' && cell === "") quoted = true;
    else if (ch === sep) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      rows.push(row.slice(0, MAX_SHEET_COLS)); row = [];
    } else cell += ch;
  }
  if ((cell !== "" || row.length) && rows.length < maxRows) { row.push(cell); rows.push(row.slice(0, MAX_SHEET_COLS)); }
  return rows;
}

const XML_ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
export const unescapeXml = (s: string): string => s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_m, e: string) => {
  if (e[0] === "#") {
    const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : "";
  }
  return XML_ENT[e.toLowerCase()] ?? "";
});

const colIndex = (ref: string): number => {
  let n = 0;
  for (const ch of /^[A-Z]+/i.exec(ref)?.[0] ?? "") n = n * 26 + (ch.toUpperCase().charCodeAt(0) - 64);
  return n - 1;
};

async function openZip(buf: Buffer): Promise<JSZip> {
  const zip = await JSZip.loadAsync(buf);
  let total = 0;
  for (const f of Object.values(zip.files)) {
    const size = (f as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0;
    total += size;
    if (total > MAX_UNZIPPED_BYTES) throw new ToolRefusal("This file inflates to far more than it should, so it was not opened.");
  }
  return zip;
}

interface Sheet { name: string; rows: string[][] }

async function xlsxSheets(buf: Buffer): Promise<Sheet[]> {
  const zip = await openZip(buf);
  const read = async (p: string): Promise<string | null> => (await zip.file(p)?.async("string")) ?? null;
  const wb = await read("xl/workbook.xml");
  if (!wb) throw new ToolRefusal("This does not look like an Excel (.xlsx) file.");
  const rels = (await read("xl/_rels/workbook.xml.rels")) ?? "";
  const target = new Map<string, string>();
  for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = /\bId="([^"]*)"/.exec(m[0])?.[1];
    const t = /\bTarget="([^"]*)"/.exec(m[0])?.[1];
    if (id && t) target.set(id, t.startsWith("/") ? t.slice(1) : `xl/${t}`);
  }
  const shared: string[] = [];
  const sst = await read("xl/sharedStrings.xml");
  if (sst) for (const m of sst.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) shared.push(unescapeXml([...m[1]!.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join("")));
  const sheets: Sheet[] = [];
  for (const m of wb.matchAll(/<sheet\b[^>]*>/g)) {
    const name = unescapeXml(/\bname="([^"]*)"/.exec(m[0])?.[1] ?? `Sheet${sheets.length + 1}`);
    const rid = /\br:id="([^"]*)"/.exec(m[0])?.[1];
    const path = rid ? target.get(rid) : undefined;
    const xml = path ? await read(path) : null;
    if (xml === null) continue;
    const rows: string[][] = [];
    for (const rm of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      if (rows.length >= MAX_SHEET_ROWS) break;
      const row: string[] = [];
      for (const cm of rm[1]!.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = cm[1] ?? "";
        const idx = colIndex(/\br="([A-Z]+\d+)"/i.exec(attrs)?.[1] ?? "A1");
        if (idx >= MAX_SHEET_COLS) continue;
        const type = /\bt="([^"]*)"/.exec(attrs)?.[1];
        const body = cm[2] ?? "";
        let v: string;
        if (type === "inlineStr") v = unescapeXml([...body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join(""));
        else {
          const raw = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? "";
          v = type === "s" ? (shared[Number(raw)] ?? "") : unescapeXml(raw);
        }
        while (row.length < idx) row.push("");
        row[idx] = v;
      }
      rows.push(row);
    }
    sheets.push({ name, rows });
  }
  return sheets;
}

async function odsSheets(buf: Buffer): Promise<Sheet[]> {
  const zip = await openZip(buf);
  const xml = await zip.file("content.xml")?.async("string");
  if (!xml) throw new ToolRefusal("This does not look like an OpenDocument spreadsheet (.ods).");
  const sheets: Sheet[] = [];
  for (const tm of xml.matchAll(/<table:table\b([^>]*)>([\s\S]*?)<\/table:table>/g)) {
    const name = unescapeXml(/table:name="([^"]*)"/.exec(tm[1] ?? "")?.[1] ?? `Sheet${sheets.length + 1}`);
    const rows: string[][] = [];
    for (const rm of tm[2]!.matchAll(/<table:table-row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/table:table-row>)/g)) {
      if (rows.length >= MAX_SHEET_ROWS) break;
      const repeat = Math.min(Number(/table:number-rows-repeated="(\d+)"/.exec(rm[1] ?? "")?.[1] ?? 1), 20);
      const row: string[] = [];
      for (const cm of (rm[2] ?? "").matchAll(/<table:(?:table-cell|covered-table-cell)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/table:(?:table-cell|covered-table-cell)>)/g)) {
        const crep = Math.min(Number(/table:number-columns-repeated="(\d+)"/.exec(cm[1] ?? "")?.[1] ?? 1), MAX_SHEET_COLS);
        const text = unescapeXml([...(cm[2] ?? "").matchAll(/<text:p\b[^>]*>([\s\S]*?)<\/text:p>/g)].map((p) => p[1]!.replace(/<[^>]+>/g, "")).join("\n"));
        for (let i = 0; i < crep && row.length < MAX_SHEET_COLS; i++) row.push(text);
      }
      while (row.length && row[row.length - 1] === "") row.pop();
      for (let i = 0; i < repeat && rows.length < MAX_SHEET_ROWS; i++) rows.push(row.slice());
    }
    while (rows.length && rows[rows.length - 1]!.length === 0) rows.pop();
    sheets.push({ name, rows });
  }
  return sheets;
}

const sheetsText = (sheets: Sheet[]): string => sheets.map((s) => `## ${s.name}\n${s.rows.map((r) => r.join("\t")).join("\n")}`).join("\n\n");

/** Reads a document file into text (and the first sheet's rows). Throws ToolRefusal with a plain sentence when it cannot. */
export async function readDocumentContent(full: string, name: string): Promise<DocContent> {
  const st = statSync(full);
  if (!st.isFile()) throw new ToolRefusal("That is not a file.");
  if (st.size > MAX_DOC_BYTES) throw new ToolRefusal(`That file is larger than ${MAX_DOC_BYTES / (1024 * 1024)} MB, so it was not opened.`);
  const ext = extname(name).toLowerCase();
  if (ext === ".xls") throw new ToolRefusal("Old .xls files cannot be read here. Save the file as .xlsx or .csv and try again.");
  const buf = readFileSync(full);
  if (ext === ".xlsx" || ext === ".xlsm" || ext === ".ods") {
    let sheets: Sheet[];
    try { sheets = ext === ".ods" ? await odsSheets(buf) : await xlsxSheets(buf); } catch (e) {
      if (e instanceof ToolRefusal) throw e;
      throw new ToolRefusal("This spreadsheet could not be read. It may be damaged or password protected.");
    }
    const note = sheets.some((s) => s.rows.length >= MAX_SHEET_ROWS) ? `only the first ${MAX_SHEET_ROWS} rows and ${MAX_SHEET_COLS} columns of each sheet are read` : undefined;
    return { kind: ext === ".ods" ? "ods" : "xlsx", text: sheetsText(sheets), rows: sheets[0]?.rows ?? [], ...(note ? { note } : {}) };
  }
  if (ext === ".csv" || ext === ".tsv") {
    const t = buf.toString("utf8").replace(/^﻿/, "");
    if (looksBinary(buf)) throw new ToolRefusal("This file does not look like text.");
    return { kind: "csv", text: t, rows: ext === ".tsv" ? t.split(/\r?\n/).slice(0, MAX_SHEET_ROWS).map((l) => l.split("\t").slice(0, MAX_SHEET_COLS)) : parseCsv(t) };
  }
  const ex = await extractText(name, buf);
  if (ex.status === "unreadable") {
    if (ex.kind === "other" || ex.kind === "image") return { kind: "other", text: "", note: ex.note ?? "REO cannot read this kind of file" };
    throw new ToolRefusal(ex.note ? `This ${ex.kind === "pdf" ? "PDF" : "Word file"} could not be read: ${ex.note}.` : "This file could not be read.");
  }
  return { kind: ex.kind === "pdf" ? "pdf" : ex.kind === "docx" ? "docx" : "text", text: ex.text, ...(ex.note ? { note: ex.note } : {}) };
}

const readDocumentTool: ToolDef = {
  id: "read_document", group: "files", title: "Read a document",
  description: "Reads Excel (.xlsx), OpenDocument (.ods), CSV, Word (.docx) and PDF files as text.",
  more: `Files up to ${MAX_DOC_BYTES / (1024 * 1024)} MB. Spreadsheets show the first ${MAX_SHEET_ROWS} rows and ${MAX_SHEET_COLS} columns of each sheet. PDFs give their text only (scanned pages have none). Old .xls files are not read: save them as .xlsx or .csv. The answer is cut at ${MAX_DOC_CHARS.toLocaleString("en-US")} characters.`,
  inputs: [{ name: "path", type: "text", required: true, about: "<name>/folder/file.xlsx (or .ods, .csv, .docx, .pdf)" }],
  risk: "read", confirm: false,
  async run(args, ctx): Promise<ToolResult> {
    const r = resolveWorkspacePath(ctx, argRequired(args, "path", 400));
    const d = await readDocumentContent(r.full, basename(r.full));
    if (!d.text.trim()) return { ok: true, text: `${r.shown}: ${d.note ?? "no text was found in this file"}.` };
    const body = truncate(redactSecrets(d.text), MAX_DOC_CHARS);
    return { ok: true, text: untrusted(r.shown, body + (d.note ? `\n(${d.note})` : "")) };
  },
};

// ---------- search_files ----------

/** A glob (* ** ?) as a regular expression. A pattern without a slash is matched against the file name only. */
export function globToRegExp(glob: string): { re: RegExp; nameOnly: boolean } {
  if (glob.length > MAX_GLOB_CHARS) throw new ToolRefusal("The file_glob is too long.");
  const nameOnly = !glob.includes("/");
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i]!;
    if (ch === "*") { if (glob[i + 1] === "*") { out += ".*"; i++; if (glob[i + 1] === "/") i++; } else out += "[^/]*"; }
    else if (ch === "?") out += "[^/]";
    else out += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return { re: new RegExp(`^${out}$`, "i"), nameOnly };
}

/** Refuses a pattern that is too long or has a repeat inside a repeat (it can freeze the engine). */
export function safeRegExp(pattern: string): RegExp {
  if (!pattern.trim()) throw new ToolRefusal('"pattern" is needed.');
  if (pattern.length > MAX_REGEX_CHARS) throw new ToolRefusal(`The pattern is longer than ${MAX_REGEX_CHARS} characters.`);
  if (/\((?:[^()\\]|\\.)*[+*](?:[^()\\]|\\.)*\)[+*{]/.test(pattern) || /\\[1-9]/.test(pattern)) throw new ToolRefusal("That pattern repeats a repeat (or uses a back reference), which can freeze the search. Write a simpler one.");
  try { return new RegExp(pattern, "i"); } catch { throw new ToolRefusal("That is not a valid pattern."); }
}

const searchFilesTool: ToolDef = {
  id: "search_files", group: "files", title: "Search in files",
  description: "Finds lines that match a pattern in your repos, the vault, and REO's scratch and reports folders.",
  more: `The pattern is a regular expression (ignoring case); file_glob limits which files (for example **/*.ts). Stops after ${MAX_MATCHES} matches, ${MAX_SEARCH_FILES.toLocaleString("en-US")} files or ${SEARCH_TIMEOUT_MS / 1000} seconds and says so. Secret files, links, node_modules and .git are skipped; matches are shown after secret values are replaced.`,
  inputs: [
    { name: "pattern", type: "text", required: true, about: "A regular expression." },
    { name: "path", type: "text", required: false, about: "Search only under <name>/folder. Default: everything." },
    { name: "file_glob", type: "text", required: false, about: "For example *.ts or src/**/*.json" },
  ],
  risk: "read", confirm: false,
  async run(args, ctx): Promise<ToolResult> {
    const re = safeRegExp(argText(args, "pattern", 400));
    const glob = argText(args, "file_glob", 300).trim();
    const g = glob ? globToRegExp(glob.replace(/\\/g, "/")) : null;
    const only = argText(args, "path", 400).trim();
    const starts: { label: string; dir: string }[] = [];
    if (only) { const r = resolveWorkspacePath(ctx, only); starts.push({ label: r.shown, dir: r.full }); }
    else {
      for (const root of fileRoots(ctx.cfg)) { try { starts.push({ label: root.id, dir: realpathSync.native(root.path) }); } catch { /* a missing folder is skipped */ } }
      for (const [id, dir] of [[SCRATCH_ID, ctx.scratchDir], [REPORTS_ID, ctx.reportsDir]] as const) { try { mkdirSync(dir, { recursive: true }); starts.push({ label: id, dir: realpathSync.native(dir) }); } catch { /* skipped */ } }
    }
    const deadline = Date.now() + SEARCH_TIMEOUT_MS;
    const out: string[] = [];
    let seen = 0;
    let stopped = "";
    for (const s of starts) {
      if (stopped) break;
      if (!statSync(s.dir).isDirectory()) throw new ToolRefusal("path must be a folder. Use read_file for one file.");
      const stack: { dir: string; rel: string; depth: number }[] = [{ dir: s.dir, rel: "", depth: 0 }];
      while (stack.length && !stopped) {
        const { dir, rel, depth } = stack.pop()!;
        let entries;
        try { entries = readdirSync(dir, { withFileTypes: true }); } catch { continue; }
        entries.sort((a, b) => (a.name < b.name ? -1 : 1));
        for (const e of entries) {
          const r = rel ? `${rel}/${e.name}` : e.name;
          if (e.isSymbolicLink() || isSecretPath(r)) continue;
          const full = join(dir, e.name);
          if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name) && depth < MAX_DEPTH) stack.push({ dir: full, rel: r, depth: depth + 1 }); continue; }
          if (!e.isFile()) continue;
          if (g && !g.re.test(g.nameOnly ? e.name : r)) continue;
          if (++seen > MAX_SEARCH_FILES) stopped = "file limit"; else if (Date.now() > deadline) stopped = "time limit";
          if (stopped) break;
          if (seen % 50 === 0) await new Promise<void>((res) => setImmediate(res));
          let body: string;
          try {
            if (statSync(full).size > MAX_FILE_BYTES) continue;
            const buf = readFileSync(full);
            if (looksBinary(buf)) continue;
            body = buf.toString("utf8");
          } catch { continue; }
          const lines = redactSecrets(body).split("\n");
          for (let i = 0; i < lines.length && out.length < MAX_MATCHES; i++) {
            const line = (lines[i] as string).slice(0, MAX_LINE_SCAN);
            if (re.test(line)) out.push(`${s.label}/${r}:${i + 1}: ${line.trim().slice(0, 200)}`);
          }
          if (out.length >= MAX_MATCHES) { stopped = "match limit"; break; }
        }
      }
    }
    const note = stopped ? `\n(stopped at the ${stopped}; the results may be incomplete)` : "";
    return { ok: true, text: untrusted("search results", truncate(out.length ? out.join("\n") : "No matches.") + note) };
  },
};

// ---------- a small line diff ----------

/** A unified-style diff of two texts, three lines of context, capped. Not a patch for `git apply`; it is for people to read. */
export function lineDiff(oldText: string, newText: string, name: string, cap = MAX_DIFF_CHARS): string {
  const a = oldText === "" ? [] : oldText.split("\n");
  const b = newText === "" ? [] : newText.split("\n");
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const am = a.slice(pre, a.length - suf);
  const bm = b.slice(pre, b.length - suf);
  type Op = { t: " " | "-" | "+"; s: string };
  const ops: Op[] = [];
  for (let i = 0; i < pre; i++) ops.push({ t: " ", s: a[i]! });
  if (am.length * bm.length <= 4_000_000) {
    const dp: Uint32Array[] = Array.from({ length: am.length + 1 }, () => new Uint32Array(bm.length + 1));
    for (let i = am.length - 1; i >= 0; i--) for (let j = bm.length - 1; j >= 0; j--) dp[i]![j] = am[i] === bm[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    let i = 0, j = 0;
    while (i < am.length || j < bm.length) {
      if (i < am.length && j < bm.length && am[i] === bm[j]) { ops.push({ t: " ", s: am[i]! }); i++; j++; }
      else if (i < am.length && (j === bm.length || dp[i + 1]![j]! >= dp[i]![j + 1]!)) { ops.push({ t: "-", s: am[i]! }); i++; }
      else { ops.push({ t: "+", s: bm[j]! }); j++; }
    }
  } else {
    for (const s of am) ops.push({ t: "-", s });
    for (const s of bm) ops.push({ t: "+", s });
  }
  for (let i = a.length - suf; i < a.length; i++) ops.push({ t: " ", s: a[i]! });
  const CONTEXT = 3;
  const keep = new Array<boolean>(ops.length).fill(false);
  ops.forEach((o, i) => { if (o.t !== " ") for (let k = Math.max(0, i - CONTEXT); k <= Math.min(ops.length - 1, i + CONTEXT); k++) keep[k] = true; });
  const out: string[] = [`--- ${name}`, `+++ ${name}`];
  let gap = false;
  ops.forEach((o, i) => {
    if (!keep[i]) { gap = true; return; }
    if (gap && out.length > 2) out.push("...");
    gap = false;
    out.push(`${o.t}${o.s.slice(0, 300)}`);
  });
  if (out.length === 2) return "(no changes)";
  const text = out.join("\n");
  return text.length > cap ? `${text.slice(0, cap)}\n... (diff cut short)` : text;
}

// ---------- write_file and patch ----------

function writeTarget(ctx: ToolCtx, input: string): Resolved {
  const id = input.trim().replace(/\\/g, "/").split("/")[0] ?? "";
  if (id !== SCRATCH_ID) {
    const known = workspaceNames(ctx.cfg).includes(id);
    throw new ToolRefusal(known
      ? `"${id}" is read only: REO never writes in your repos, the vault or the reports folder from here. Write in ${SCRATCH_ID}/ instead.`
      : `Write paths as ${SCRATCH_ID}/relative/path. Files can only be written in REO's scratch folder.`);
  }
  if (!input.trim().replace(/\\/g, "/").includes("/")) throw new ToolRefusal(`Give a file name after ${SCRATCH_ID}/, for example ${SCRATCH_ID}/notes.txt.`);
  const r = resolveWorkspacePath(ctx, input, { forWrite: true, mustExist: false });
  if (!r.writable) throw new ToolRefusal("That folder is read only.");
  return r;
}

function checkContent(content: string): void {
  if (Buffer.byteLength(content, "utf8") > MAX_WRITE_BYTES) throw new ToolRefusal(`That is larger than ${MAX_WRITE_BYTES / 1024} KB. Write less at a time.`);
  if (content.includes("\0")) throw new ToolRefusal("The text holds unreadable (binary) characters.");
  const m = maskOutgoing(content);
  if (!m.ok) throw new ToolRefusal(`Not written: the text looks like it holds a secret (${m.blocked.map((b) => b.kind).join(", ")}).`);
}

const existingText = (full: string): string | null => {
  try {
    const st = statSync(full);
    if (!st.isFile()) return null;
    if (st.size > MAX_WRITE_BYTES * 2) throw new ToolRefusal("The existing file is too large to change from chat.");
    return readFileSync(full, "utf8");
  } catch (e) {
    if (e instanceof ToolRefusal) throw e;
    return null;
  }
};

function saveText(ctx: ToolCtx, r: Resolved, content: string, verb: string): ToolResult {
  const tmp = `${r.full}.${createHash("sha256").update(String(Math.random())).digest("hex").slice(0, 8)}.tmp`;
  mkdirSync(dirname(r.full), { recursive: true });
  writeFileSync(tmp, content, "utf8");
  renameSync(tmp, r.full);
  const bytes = Buffer.byteLength(content, "utf8");
  const card: ChatCard = {
    kind: "file", title: `${verb} ${r.shown}`, status: "done",
    file: { name: basename(r.full), kind: "text", savedAs: relToData(ctx, r.full), bytes, preview: { type: "text", text: content.slice(0, 1200) } },
    summary: `${verb} ${r.shown} (${bytes} bytes).`,
  };
  return { ok: true, text: `${verb} ${r.shown} (${bytes} bytes).`, card };
}

const needConfirm = (ctx: ToolCtx): ToolResult | null => (ctx.confirmed ? null : { ok: false, text: "Not done: the person has not confirmed this change." });

const writeFileTool: ToolDef = {
  id: "write_file", group: "files", title: "Write a file",
  description: "Writes a text file in REO's scratch folder. Shows the change first and waits for you.",
  more: `Only the scratch folder is written; your repos, the vault and the reports folder are read only and are refused, not offered. Up to ${MAX_WRITE_BYTES / 1024} KB. Text that looks like a secret is refused. If the file exists you see a diff of what changes.`,
  inputs: [
    { name: "path", type: "text", required: true, about: `${SCRATCH_ID}/file.txt` },
    { name: "content", type: "text", required: true, about: "The whole new text of the file." },
  ],
  risk: "changes-data", confirm: true,
  prepare(args, ctx): ToolPreview {
    const r = writeTarget(ctx, argRequired(args, "path", 400));
    const content = typeof args["content"] === "string" ? args["content"] : "";
    if (!content) throw new ToolRefusal('"content" is needed.');
    checkContent(content);
    const old = r.exists ? existingText(r.full) : null;
    return {
      what: old === null ? `Create ${r.shown}` : `Replace the text of ${r.shown}`,
      where: "REO's scratch folder",
      sends: { path: r.shown, bytes: Buffer.byteLength(content, "utf8"), replacesExistingFile: old !== null },
      diff: lineDiff(old ?? "", content, r.shown),
    };
  },
  async run(args, ctx): Promise<ToolResult> {
    const no = needConfirm(ctx); if (no) return no;
    const r = writeTarget(ctx, argRequired(args, "path", 400));
    const content = typeof args["content"] === "string" ? args["content"] : "";
    if (!content) throw new ToolRefusal('"content" is needed.');
    checkContent(content);
    const had = r.exists && existingText(r.full) !== null;
    return saveText(ctx, r, content, had ? "Replaced" : "Created");
  },
};

/** The new text of a patch, or a ToolRefusal that says why it cannot be made. */
function patched(ctx: ToolCtx, args: Record<string, unknown>): { r: Resolved; old: string; next: string; count: number } {
  const r = writeTarget(ctx, argRequired(args, "path", 400));
  if (!r.exists) throw new ToolRefusal("That file does not exist. Use write_file to create it.");
  const oldText = typeof args["old_text"] === "string" ? args["old_text"] : "";
  const newText = typeof args["new_text"] === "string" ? args["new_text"] : "";
  if (!oldText) throw new ToolRefusal('"old_text" is needed: the exact text to replace.');
  if (oldText === newText) throw new ToolRefusal("old_text and new_text are the same, so nothing would change.");
  const cur = existingText(r.full);
  if (cur === null) throw new ToolRefusal("That is not a text file.");
  const count = cur.split(oldText).length - 1;
  if (count === 0) throw new ToolRefusal("old_text was not found in the file. It must match exactly, including spaces and line breaks.");
  if (count > 1 && !argBool(args, "replace_all")) throw new ToolRefusal(`old_text was found ${count} times. Add more text around it so it matches once, or set replace_all to true.`);
  const next = argBool(args, "replace_all") ? cur.split(oldText).join(newText) : cur.replace(oldText, () => newText);
  checkContent(next);
  return { r, old: cur, next, count: argBool(args, "replace_all") ? count : 1 };
}

const patchTool: ToolDef = {
  id: "patch", group: "files", title: "Change part of a file",
  description: "Replaces exact text in a file in REO's scratch folder. Shows the diff first and waits for you.",
  more: "old_text must match exactly once, or replace_all must be true. Only the scratch folder is changed; your repos and the vault are read only and are refused. The file is checked again right before the change.",
  inputs: [
    { name: "path", type: "text", required: true, about: `${SCRATCH_ID}/file.txt` },
    { name: "old_text", type: "text", required: true, about: "The exact text to replace." },
    { name: "new_text", type: "text", required: true, about: "The text that goes there." },
    { name: "replace_all", type: "boolean", required: false, about: "Replace every match instead of requiring exactly one." },
  ],
  risk: "changes-data", confirm: true,
  prepare(args, ctx): ToolPreview {
    const p = patched(ctx, args);
    return {
      what: `Change ${p.count} place${p.count === 1 ? "" : "s"} in ${p.r.shown}`,
      where: "REO's scratch folder",
      sends: { path: p.r.shown, replacements: p.count },
      diff: lineDiff(p.old, p.next, p.r.shown),
    };
  },
  async run(args, ctx): Promise<ToolResult> {
    const no = needConfirm(ctx); if (no) return no;
    const p = patched(ctx, args);
    const res = saveText(ctx, p.r, p.next, "Changed");
    return { ...res, text: `Changed ${p.count} place${p.count === 1 ? "" : "s"} in ${p.r.shown}.` };
  },
};

export const FILE_TOOLS: ToolDef[] = [listDirTool, readFileTool, readDocumentTool, searchFilesTool, writeFileTool, patchTool];
