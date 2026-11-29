// Files the owner downloads: the QA bug sheet, the defect report and one chat answer. All text is masked.
// A copy is kept under .artifacts/exports in REO's own folder.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { listProductionDefects } from "../defects/store.ts";
import { maskOutgoing } from "../mask/mask.ts";
import { buildBugSheet } from "../qa/defects.ts";
import { getCodeReviewRun } from "../review/branch-review.ts";
import type { GuardConfig } from "../types.ts";
import { csvCell } from "../util/csv.ts";
import { docx, xlsx } from "../util/ooxml.ts";
import { makePdf, type PdfBlock } from "../util/pdf.ts";

export const EXPORT_FORMATS = ["xlsx", "docx", "csv", "pdf"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];
const MAX_ANSWER_CHARS = 200_000;

export class ExportError extends Error {}
export interface Exported { filename: string; path: string; base64: string }

const masked = (s: string): string => {
  const m = maskOutgoing(s);
  return m.ok ? m.text : "[withheld: it looked like a secret]";
};
const toCsv = (rows: string[][]): Buffer => Buffer.from(`\uFEFF${rows.map((r) => r.map(csvCell).join(",")).join("\r\n")}\r\n`, "utf8");
const toText = (title: string, rows: string[][]): string =>
  [`# ${title}`, ...rows.slice(1).flatMap((r, i) => ["", `## Item ${i + 1}`, ...rows[0]!.map((h, k) => `${h}: ${r[k] ?? ""}`)])].join("\n");

/** The PDF holds the same content as the Word file: one block per item, each field on its own aligned line. */
const pdfOf = (title: string, rows: string[][]): Promise<Buffer> =>
  makePdf({
    title,
    subtitle: `Made by SPIL REO on ${new Date().toISOString().slice(0, 10)}`,
    blocks: rows.slice(1).flatMap((r, i): PdfBlock[] => [
      { type: "heading", text: `Item ${i + 1}`, level: 2 },
      { type: "fields", rows: rows[0]!.map((h, k): [string, string] => [h, r[k] ?? ""]).filter(([, v]) => v !== "") },
    ]),
  });

/** A chat answer: lines starting with # become headings, the rest is plain text. */
function answerPdf(text: string): Promise<Buffer> {
  const blocks: PdfBlock[] = [];
  let para: string[] = [];
  const flush = () => { if (para.length) blocks.push({ type: "text", text: para.join("\n") }); para = []; };
  for (const l of text.split(/\r?\n/)) {
    const h = /^(#{1,6})\s+(.*)$/.exec(l);
    if (h) { flush(); blocks.push({ type: "heading", text: h[2]!, level: h[1]!.length === 1 ? 1 : h[1]!.length === 2 ? 2 : 3 }); }
    else if (!l.trim()) flush();
    else para.push(l);
  }
  flush();
  return makePdf({ title: "Chat answer", subtitle: `Made by SPIL REO on ${new Date().toISOString().slice(0, 10)}`, blocks });
}

export async function exportFile(cfg: GuardConfig, input: { kind: unknown; format: unknown; runId?: unknown; ids?: unknown; text?: unknown }): Promise<Exported> {
  const format = EXPORT_FORMATS.find((f) => f === input.format);
  if (!format) throw new ExportError(`Use format: ${EXPORT_FORMATS.join(", ")}.`);
  let slug: string;
  let data: Buffer;
  const table = async (title: string, rows: string[][]): Promise<Buffer> => {
    const safe = rows.map((r) => r.map(masked));
    return format === "xlsx" ? xlsx(safe) : format === "csv" ? toCsv(safe) : format === "pdf" ? pdfOf(title, safe) : docx(toText(title, safe));
  };
  if (input.kind === "answer") {
    if (format !== "docx" && format !== "pdf") throw new ExportError("A chat answer downloads as a Word or PDF file.");
    const text = typeof input.text === "string" ? input.text.slice(0, MAX_ANSWER_CHARS) : "";
    if (!text.trim()) throw new ExportError("There is no text to export.");
    const m = maskOutgoing(text);
    if (!m.ok) throw new ExportError("Not exported: the text looks like it holds a secret.");
    slug = "answer";
    data = format === "pdf" ? await answerPdf(m.text) : docx(m.text);
  } else if (input.kind === "bug-sheet") {
    const sheet = typeof input.runId === "string" ? buildBugSheet(cfg, input.runId) : null;
    if (!sheet) throw new ExportError("No such QA run.");
    slug = "bug-sheet";
    data = await table("Bug sheet", [
      ["Fingerprint", "Severity", "Journey", "Step", "Occurrences", "Widths", "Expected", "Actual", "Screenshots"],
      ...sheet.bugs.map((b) => [b.fingerprint, b.severity, b.journey, b.step, String(b.occurrences), b.widths.join(";"), b.expected, b.actual, b.screenshots.join(";")]),
    ]);
  } else if (input.kind === "defects") {
    const ids = Array.isArray(input.ids) ? input.ids.map(String) : [];
    // Sample records are not exported.
    const list = listProductionDefects(cfg.dataDir).filter((d) => !ids.length || ids.includes(d.id));
    if (!list.length) throw new ExportError("There are no real defects to export.");
    slug = "defects";
    data = await table("Defect report", [
      ["Id", "Title", "Severity", "Status", "App", "Branch", "Tested", "Expected", "Actual", "Steps"],
      ...list.map((d) => [d.id, d.title, d.severity, d.status, d.appName, d.branch, d.testedDate, d.expected, d.actual, d.reproSteps.join("\n")]),
    ]);
  } else if (input.kind === "code-review") {
    const run = typeof input.runId === "string" ? getCodeReviewRun(cfg.dataDir, input.runId) : null;
    if (!run) throw new ExportError("No such code review run.");
    slug = "code-review";
    data = await table(`Code Review: ${run.repoId}@${run.branch}`, [
      ["Severity", "Category", "Engine", "File", "Line", "Title", "Detail", "Suggestion"],
      ...run.findings.map((f) => [
        f.severity,
        f.category,
        f.sourceEngine,
        f.file,
        f.line !== null ? String(f.line) : "",
        f.title,
        f.message,
        f.suggestion ?? "",
      ]),
    ]);
  } else throw new ExportError("Use kind: bug-sheet, defects, code-review or answer.");

  const dir = resolve(join(cfg.root, ".artifacts", "exports"));
  mkdirSync(dir, { recursive: true });
  const filename = `SPIL-REO-${slug}-${Date.now()}.${format}`;
  const path = join(dir, filename);
  writeFileSync(path, data);
  return { filename, path, base64: data.toString("base64") };
}
