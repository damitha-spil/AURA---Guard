// Chat tools, group "documents": create_csv, create_excel, create_word, create_pdf, create_pptx, preview_file.
// Each create_* writes a new file in REO's reports folder after the person confirms. REO never invents values:
// a file holds only the rows, text and slides the caller passed. The file name is made here (title + short id);
// no path ever comes from a model, and an existing file is never overwritten.

import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join, relative } from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";
import type { PDFFont } from "pdf-lib";
import JSZip from "jszip";
import { redactSecrets } from "../../tools/native/common.ts";
import type { ChatCard, CardFileInfo } from "./chat-card.ts";
import { clip } from "./chat-card.ts";
import { MAX_UNZIPPED_BYTES, readDocumentContent, unescapeXml } from "./tools-files.ts";
import type { ToolCtx, ToolDef, ToolInput, ToolPreview, ToolResult } from "./tool-types.ts";
import { ToolRefusal } from "./tool-types.ts";
import { resolveWorkspacePath } from "./workspace.ts";

export const MAX_TABLE_ROWS = 10_000;
export const MAX_TABLE_COLS = 100;
export const MAX_CELL_CHARS = 5_000;
export const MAX_DOC_TEXT_CHARS = 200_000;
export const MAX_SLIDES = 100;
export const MAX_BULLETS = 20;
export const MAX_SHEETS = 20;
const PREVIEW_ROWS = 8;
const PREVIEW_COLS = 8;
const PREVIEW_TEXT = 1200;

// ---------- values: only what the caller gave ----------

export type Cell = string | number | boolean | null;

/** A text cell that starts like a formula is written with a leading apostrophe, so a spreadsheet shows it as text. */
export function guardCell(s: string): string {
  if (/^[+-]?\d+(?:[.,]\d+)?$/.test(s)) return s;
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
}

function cellOf(v: unknown): Cell {
  if (v === null || v === undefined) return null;
  if (typeof v === "string") return v.slice(0, MAX_CELL_CHARS);
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "boolean") return v;
  throw new ToolRefusal("A cell must be text, a number, true/false or empty.");
}

interface Table { name: string; columns: string[]; rows: Cell[][] }

function tableOf(raw: unknown, fallbackName: string): Table {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const columns = Array.isArray(o["columns"]) ? (o["columns"] as unknown[]).slice(0, MAX_TABLE_COLS).map((c) => String(c ?? "").slice(0, 200)) : [];
  const list = Array.isArray(o["rows"]) ? (o["rows"] as unknown[]) : [];
  if (list.length === 0) throw new ToolRefusal("No rows were given. REO does not make up values: pass the rows you want in the file.");
  if (list.length > MAX_TABLE_ROWS) throw new ToolRefusal(`Too many rows (the limit is ${MAX_TABLE_ROWS.toLocaleString("en-US")}).`);
  const rows = list.map((r): Cell[] => {
    if (Array.isArray(r)) return r.slice(0, MAX_TABLE_COLS).map(cellOf);
    if (r && typeof r === "object" && columns.length) return columns.map((c) => cellOf((r as Record<string, unknown>)[c]));
    throw new ToolRefusal("Each row must be a list of cells (or an object keyed by the column names).");
  });
  const name = typeof o["name"] === "string" && o["name"].trim() ? o["name"].trim() : fallbackName;
  return { name, columns, rows };
}

const textOfCell = (c: Cell): string => (c === null ? "" : typeof c === "string" ? guardCell(c) : String(c));

// ---------- file writers ----------

const BAD_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g;
export const xmlText = (s: string): string => s.replace(BAD_XML, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships";
const OD = "http://schemas.openxmlformats.org/officeDocument/2006";
const CT_NS = "http://schemas.openxmlformats.org/package/2006/content-types";

async function zipBytes(files: Record<string, string>): Promise<Uint8Array> {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(files)) zip.file(name, content);
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}

export function csvBytes(t: Table): Uint8Array {
  const q = (s: string): string => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const lines: string[] = [];
  if (t.columns.length) lines.push(t.columns.map((c) => q(guardCell(c))).join(","));
  for (const r of t.rows) lines.push(r.map((c) => q(textOfCell(c))).join(","));
  // The byte order mark lets Excel read accented letters correctly.
  return Buffer.from(`﻿${lines.join("\r\n")}\r\n`, "utf8");
}

const colRef = (i: number): string => { let n = i + 1; let s = ""; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };

function sheetXml(t: Table): string {
  const rows: string[] = [];
  const emit = (cells: { v: Cell; header?: boolean }[], r: number): void => {
    const cs = cells.map((c, i) => {
      if (c.v === null || c.v === "") return "";
      const ref = `${colRef(i)}${r}`;
      const s = c.header ? ' s="1"' : "";
      if (typeof c.v === "number") return `<c r="${ref}"${s}><v>${c.v}</v></c>`;
      if (typeof c.v === "boolean") return `<c r="${ref}" t="b"${s}><v>${c.v ? 1 : 0}</v></c>`;
      return `<c r="${ref}" t="inlineStr"${s}><is><t xml:space="preserve">${xmlText(guardCell(c.v))}</t></is></c>`;
    }).join("");
    rows.push(`<row r="${r}">${cs}</row>`);
  };
  let r = 1;
  if (t.columns.length) emit(t.columns.map((v) => ({ v, header: true })), r++);
  for (const row of t.rows) emit(row.map((v) => ({ v })), r++);
  return `${XML_HEAD}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows.join("")}</sheetData></worksheet>`;
}

export function sheetName(raw: string, used: Set<string>): string {
  let base = raw.replace(/[\[\]:*?/\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, 31) || "Sheet";
  let name = base;
  for (let i = 2; used.has(name.toLowerCase()); i++) name = `${base.slice(0, 28)} ${i}`;
  used.add(name.toLowerCase());
  return name;
}

export async function xlsxBytes(tables: Table[]): Promise<Uint8Array> {
  const used = new Set<string>();
  const names = tables.map((t) => sheetName(t.name, used));
  const files: Record<string, string> = {
    "[Content_Types].xml": `${XML_HEAD}<Types xmlns="${CT_NS}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${tables.map((_t, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}</Types>`,
    "_rels/.rels": `${XML_HEAD}<Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="${OD}/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `${XML_HEAD}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${OD}/relationships"><sheets>${names.map((n, i) => `<sheet name="${xmlText(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `${XML_HEAD}<Relationships xmlns="${REL_NS}">${tables.map((_t, i) => `<Relationship Id="rId${i + 1}" Type="${OD}/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${tables.length + 1}" Type="${OD}/relationships/styles" Target="styles.xml"/></Relationships>`,
    "xl/styles.xml": `${XML_HEAD}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs></styleSheet>`,
  };
  tables.forEach((t, i) => { files[`xl/worksheets/sheet${i + 1}.xml`] = sheetXml(t); });
  return zipBytes(files);
}

// ----- text documents (Word, PDF, PowerPoint share one input shape) -----

interface Section { heading: string; paragraphs: string[]; bullets: string[] }

const strList = (v: unknown, max: number, what: string): string[] => {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new ToolRefusal(`${what} must be a list of text.`);
  return v.slice(0, max).map((x) => { if (typeof x !== "string") throw new ToolRefusal(`${what} must be a list of text.`); return x.replace(/\r\n/g, "\n").slice(0, 20_000); }).filter((x) => x.trim());
};

function sectionsOf(args: Record<string, unknown>): Section[] {
  const out: Section[] = [];
  const loose = strList(args["paragraphs"], 500, "paragraphs");
  if (loose.length) out.push({ heading: "", paragraphs: loose, bullets: [] });
  if (args["sections"] !== undefined) {
    if (!Array.isArray(args["sections"])) throw new ToolRefusal("sections must be a list.");
    for (const s of (args["sections"] as unknown[]).slice(0, 200)) {
      const o = (s && typeof s === "object" ? s : {}) as Record<string, unknown>;
      out.push({ heading: typeof o["heading"] === "string" ? o["heading"].slice(0, 300) : "", paragraphs: strList(o["paragraphs"], 500, "paragraphs"), bullets: strList(o["bullets"], 200, "bullets") });
    }
  }
  const chars = out.reduce((n, s) => n + s.heading.length + s.paragraphs.join("").length + s.bullets.join("").length, 0);
  if (!out.some((s) => s.paragraphs.length || s.bullets.length)) throw new ToolRefusal("No text was given. REO does not make up content: pass the paragraphs or sections you want in the file.");
  if (chars > MAX_DOC_TEXT_CHARS) throw new ToolRefusal("That is too much text for one document.");
  return out;
}

const wRun = (text: string, extra = ""): string => {
  const parts = text.split("\n");
  return `<w:r>${extra ? `<w:rPr>${extra}</w:rPr>` : ""}${parts.map((p, i) => `${i ? "<w:br/>" : ""}<w:t xml:space="preserve">${xmlText(p)}</w:t>`).join("")}</w:r>`;
};
const para = (text: string, extra = "", spacing = 120): string => `<w:p><w:pPr><w:spacing w:after="${spacing}"/></w:pPr>${wRun(text, extra)}</w:p>`;

export async function docxBytes(title: string, sections: Section[]): Promise<Uint8Array> {
  const body: string[] = [para(title, '<w:b/><w:sz w:val="36"/>', 240)];
  for (const s of sections) {
    if (s.heading) body.push(para(s.heading, '<w:b/><w:sz w:val="28"/>', 120));
    for (const p of s.paragraphs) body.push(para(p));
    for (const b of s.bullets) body.push(`<w:p><w:pPr><w:ind w:left="360" w:hanging="260"/><w:spacing w:after="60"/></w:pPr>${wRun(`• ${b}`)}</w:p>`);
  }
  return zipBytes({
    "[Content_Types].xml": `${XML_HEAD}<Types xmlns="${CT_NS}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    "_rels/.rels": `${XML_HEAD}<Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="${OD}/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    "word/document.xml": `${XML_HEAD}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body.join("")}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`,
  });
}

export async function pdfBytes(title: string, sections: Section[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(title.slice(0, 200));
  doc.setProducer("SPIL REO");
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const W = 595.28, H = 841.89, M = 56;
  let page = doc.addPage([W, H]);
  let y = H - M;
  const set = new Set(font.getCharacterSet());
  const clean = (s: string): string => [...s.replace(/\t/g, "    ")].map((ch) => (ch === "\n" || set.has(ch.codePointAt(0)!) ? ch : "?")).join("");
  const wrap = (text: string, f: PDFFont, size: number, width: number): string[] => {
    const lines: string[] = [];
    for (const hard of clean(text).split("\n")) {
      let line = "";
      for (const word of hard.split(/ +/)) {
        const cand = line ? `${line} ${word}` : word;
        if (f.widthOfTextAtSize(cand, size) <= width) { line = cand; continue; }
        if (line) lines.push(line);
        let w = word;
        while (f.widthOfTextAtSize(w, size) > width && w.length > 1) {
          let n = w.length - 1;
          while (n > 1 && f.widthOfTextAtSize(w.slice(0, n), size) > width) n--;
          lines.push(w.slice(0, n)); w = w.slice(n);
        }
        line = w;
      }
      lines.push(line);
    }
    return lines;
  };
  const draw = (text: string, f: PDFFont, size: number, indent = 0, after = 6): void => {
    const lh = size * 1.35;
    for (const l of wrap(text, f, size, W - 2 * M - indent)) {
      if (y - lh < M) { page = doc.addPage([W, H]); y = H - M; }
      y -= lh;
      if (l) page.drawText(l, { x: M + indent, y, size, font: f });
    }
    y -= after;
  };
  draw(title, bold, 18, 0, 12);
  for (const s of sections) {
    if (s.heading) draw(s.heading, bold, 13, 0, 4);
    for (const p of s.paragraphs) draw(p, font, 11);
    for (const b of s.bullets) draw(`- ${b}`, font, 11, 12, 3);
  }
  return doc.save();
}

interface Slide { title: string; bullets: string[]; text: string }

function slidesOf(args: Record<string, unknown>): Slide[] {
  if (!Array.isArray(args["slides"]) || args["slides"].length === 0) throw new ToolRefusal("No slides were given. REO does not make up content: pass the slides you want, each with a title and bullets or text.");
  if (args["slides"].length > MAX_SLIDES) throw new ToolRefusal(`Too many slides (the limit is ${MAX_SLIDES}).`);
  return (args["slides"] as unknown[]).map((s, i) => {
    const o = (s && typeof s === "object" ? s : {}) as Record<string, unknown>;
    const title = typeof o["title"] === "string" ? o["title"].slice(0, 300) : "";
    const text = typeof o["text"] === "string" ? o["text"].slice(0, 5000) : "";
    const bullets = strList(o["bullets"], MAX_BULLETS, "bullets");
    if (!title.trim() && !text.trim() && bullets.length === 0) throw new ToolRefusal(`Slide ${i + 1} is empty.`);
    return { title, bullets, text };
  });
}

const A = "http://schemas.openxmlformats.org/drawingml/2006/main";
const P = "http://schemas.openxmlformats.org/presentationml/2006/main";
const tp = (text: string, sz: number, bold = false, bullet = false): string =>
  `<a:p>${bullet ? '<a:pPr marL="342900" indent="-342900"><a:buChar char="&#8226;"/></a:pPr>' : ""}<a:r><a:rPr lang="en-US" sz="${sz}"${bold ? ' b="1"' : ""}/><a:t>${xmlText(text)}</a:t></a:r></a:p>`;
const shape = (id: number, name: string, x: number, y: number, cx: number, cy: number, paras: string): string =>
  `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr wrap="square"/><a:lstStyle/>${paras}</p:txBody></p:sp>`;
const GROUP = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
const FILL3 = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'.repeat(3);

export async function pptxBytes(slides: Slide[]): Promise<Uint8Array> {
  const n = slides.length;
  const files: Record<string, string> = {
    "[Content_Types].xml": `${XML_HEAD}<Types xmlns="${CT_NS}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/><Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/><Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>${slides.map((_s, i) => `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join("")}</Types>`,
    "_rels/.rels": `${XML_HEAD}<Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="${OD}/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>`,
    "ppt/presentation.xml": `${XML_HEAD}<p:presentation xmlns:a="${A}" xmlns:r="${OD}/relationships" xmlns:p="${P}"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${slides.map((_s, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 2}"/>`).join("")}</p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`,
    "ppt/_rels/presentation.xml.rels": `${XML_HEAD}<Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="${OD}/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>${slides.map((_s, i) => `<Relationship Id="rId${i + 2}" Type="${OD}/relationships/slide" Target="slides/slide${i + 1}.xml"/>`).join("")}<Relationship Id="rId${n + 2}" Type="${OD}/relationships/theme" Target="theme/theme1.xml"/></Relationships>`,
    "ppt/slideMasters/slideMaster1.xml": `${XML_HEAD}<p:sldMaster xmlns:a="${A}" xmlns:r="${OD}/relationships" xmlns:p="${P}"><p:cSld><p:spTree>${GROUP}</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`,
    "ppt/slideMasters/_rels/slideMaster1.xml.rels": `${XML_HEAD}<Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="${OD}/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="${OD}/relationships/theme" Target="../theme/theme1.xml"/></Relationships>`,
    "ppt/slideLayouts/slideLayout1.xml": `${XML_HEAD}<p:sldLayout xmlns:a="${A}" xmlns:r="${OD}/relationships" xmlns:p="${P}" type="blank" preserve="1"><p:cSld name="Blank"><p:spTree>${GROUP}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`,
    "ppt/slideLayouts/_rels/slideLayout1.xml.rels": `${XML_HEAD}<Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="${OD}/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>`,
    "ppt/theme/theme1.xml": `${XML_HEAD}<a:theme xmlns:a="${A}" name="REO"><a:themeElements><a:clrScheme name="REO"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="1F2937"/></a:dk2><a:lt2><a:srgbClr val="F3F4F6"/></a:lt2><a:accent1><a:srgbClr val="2563EB"/></a:accent1><a:accent2><a:srgbClr val="0D9488"/></a:accent2><a:accent3><a:srgbClr val="D97706"/></a:accent3><a:accent4><a:srgbClr val="DC2626"/></a:accent4><a:accent5><a:srgbClr val="7C3AED"/></a:accent5><a:accent6><a:srgbClr val="4B5563"/></a:accent6><a:hlink><a:srgbClr val="2563EB"/></a:hlink><a:folHlink><a:srgbClr val="7C3AED"/></a:folHlink></a:clrScheme><a:fontScheme name="REO"><a:majorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme><a:fmtScheme name="REO"><a:fillStyleLst>${FILL3}</a:fillStyleLst><a:lnStyleLst>${'<a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>'.repeat(3)}</a:lnStyleLst><a:effectStyleLst>${"<a:effectStyle><a:effectLst/></a:effectStyle>".repeat(3)}</a:effectStyleLst><a:bgFillStyleLst>${FILL3}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`,
  };
  slides.forEach((s, i) => {
    const shapes: string[] = [];
    if (s.title.trim()) shapes.push(shape(2, "Title", 609600, 365760, 10972800, 914400, tp(s.title, 3200, true)));
    const body = [...(s.text.trim() ? s.text.split("\n").filter((l) => l.trim()).map((l) => tp(l, 2000)) : []), ...s.bullets.map((b) => tp(b, 2000, false, true))];
    if (body.length) shapes.push(shape(3, "Content", 609600, 1463040, 10972800, 4572000, body.join("")));
    files[`ppt/slides/slide${i + 1}.xml`] = `${XML_HEAD}<p:sld xmlns:a="${A}" xmlns:r="${OD}/relationships" xmlns:p="${P}"><p:cSld><p:spTree>${GROUP}${shapes.join("")}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
    files[`ppt/slides/_rels/slide${i + 1}.xml.rels`] = `${XML_HEAD}<Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="${OD}/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>`;
  });
  return zipBytes(files);
}

/** The text of each slide of a .pptx, one block per slide. */
export async function pptxText(buf: Buffer): Promise<string> {
  const zip = await JSZip.loadAsync(buf);
  let total = 0;
  for (const f of Object.values(zip.files)) total += (f as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0;
  if (total > MAX_UNZIPPED_BYTES) throw new ToolRefusal("This file inflates to far more than it should, so it was not opened.");
  const names = Object.keys(zip.files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a, b) => Number(/(\d+)\.xml$/.exec(a)![1]) - Number(/(\d+)\.xml$/.exec(b)![1]));
  const out: string[] = [];
  for (const [i, n] of names.entries()) {
    const xml = await zip.file(n)!.async("string");
    const paras = [...xml.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)].map((p) => unescapeXml([...p[1]!.matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g)].map((t) => t[1]).join(""))).filter(Boolean);
    out.push(`## Slide ${i + 1}\n${paras.join("\n")}`);
  }
  return out.join("\n\n");
}

// ---------- saving and cards ----------

const slugOf = (title: string): string => title.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "document";
const MAX_FILE_OUT = 20 * 1024 * 1024;

/** Writes a new file with a generated name. Never overwrites: the flag `wx` fails when the name exists, and a new id is tried. */
export function saveNewFile(ctx: ToolCtx, slug: string, ext: string, bytes: Uint8Array): { full: string; name: string } {
  if (bytes.byteLength > MAX_FILE_OUT) throw new ToolRefusal("That file would be larger than 20 MB.");
  mkdirSync(ctx.reportsDir, { recursive: true });
  for (let i = 0; i < 8; i++) {
    const name = `${slug}-${randomBytes(3).toString("hex")}.${ext}`;
    const full = join(ctx.reportsDir, name);
    try { writeFileSync(full, bytes, { flag: "wx" }); return { full, name }; } catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
  }
  throw new ToolRefusal("Could not find a free file name. Try again.");
}

const savedAs = (ctx: ToolCtx, full: string): string => {
  const r = relative(ctx.cfg.dataDir, full).replace(/\\/g, "/");
  return r.startsWith("..") || /^[a-z]:/i.test(r) ? basename(full) : r;
};

type FileKind = CardFileInfo["kind"];
const KIND_OF: Record<string, FileKind> = { ".csv": "csv", ".tsv": "csv", ".xlsx": "xlsx", ".xlsm": "xlsx", ".ods": "xlsx", ".pdf": "pdf", ".pptx": "pptx", ".docx": "docx", ".txt": "text", ".md": "text", ".json": "text", ".log": "text" };

const tableRows = (rows: Cell[][] | string[][], columns: string[] = []): string[][] => {
  const all: (Cell | string)[][] = columns.length ? [columns, ...rows] : [...rows];
  return all.slice(0, PREVIEW_ROWS).map((r) => r.slice(0, PREVIEW_COLS).map((c) => clip(redactSecrets(c === null ? "" : String(c)), 60)));
};

function fileCard(ctx: ToolCtx, full: string, name: string, bytes: number, preview: CardFileInfo["preview"], title: string): ChatCard {
  return {
    kind: "file", title, status: "done",
    file: { name, kind: KIND_OF[extname(name).toLowerCase()] ?? "other", savedAs: savedAs(ctx, full), bytes, ...(preview ? { preview } : {}) },
    summary: `${name} (${bytes.toLocaleString("en-US")} bytes)`,
  };
}

// ---------- the create tools ----------

interface Spec { slug: string; ext: string; label: string; counts: string; preview: CardFileInfo["preview"]; make: () => Promise<Uint8Array> }

const TITLE_INPUT: ToolInput = { name: "title", type: "text", required: true, about: "Names the file and the document." };
const SECTION_INPUTS: ToolInput[] = [
  TITLE_INPUT,
  { name: "paragraphs", type: "list", required: false, about: "Paragraphs of text." },
  { name: "sections", type: "list", required: false, about: "A list of {heading, paragraphs, bullets}." },
];
const titleOf = (args: Record<string, unknown>): string => {
  const t = typeof args["title"] === "string" ? args["title"].replace(/\s+/g, " ").trim().slice(0, 150) : "";
  if (!t) throw new ToolRefusal('"title" is needed: it names the file.');
  return t;
};
const textPreview = (title: string, sections: Section[]): CardFileInfo["preview"] => ({
  type: "text",
  text: redactSecrets([title, ...sections.flatMap((s) => [s.heading, ...s.paragraphs, ...s.bullets.map((b) => `- ${b}`)])].filter(Boolean).join("\n")).slice(0, PREVIEW_TEXT),
});

function createTool(o: { id: string; title: string; description: string; more: string; inputs: ToolInput[]; spec: (args: Record<string, unknown>) => Spec }): ToolDef {
  return {
    id: o.id, group: "documents", title: o.title, description: o.description, more: o.more, inputs: o.inputs, risk: "changes-data", confirm: true,
    prepare(args): ToolPreview {
      const s = o.spec(args);
      return {
        what: `Save a new ${s.label} file`, where: "REO's reports folder",
        sends: { file: `${s.slug}-<id>.${s.ext}`, contents: s.counts, startsWith: s.preview },
      };
    },
    async run(args, ctx): Promise<ToolResult> {
      if (!ctx.confirmed) return { ok: false, text: "Not done: the person has not confirmed this file." };
      const s = o.spec(args);
      const bytes = await s.make();
      const saved = saveNewFile(ctx, s.slug, s.ext, bytes);
      const card = fileCard(ctx, saved.full, saved.name, bytes.byteLength, s.preview, `Saved ${saved.name}`);
      card.next = ["Open the reports folder to find the file."];
      return { ok: true, text: `Saved ${saved.name} in the reports folder (${s.counts}).`, card };
    },
  };
}

const TABLE_NOTE = `Only the rows you pass are written (up to ${MAX_TABLE_ROWS.toLocaleString("en-US")} rows, ${MAX_TABLE_COLS} columns); nothing is added or filled in. A text cell that starts with = + - or @ gets a leading apostrophe so a spreadsheet cannot run it as a formula. Saved in REO's reports folder under a name made from the title; an existing file is never replaced.`;

const createCsv = createTool({
  id: "create_csv", title: "Create a CSV file", description: "Saves rows you give as a CSV file in REO's reports folder. Asks first.", more: TABLE_NOTE,
  inputs: [TITLE_INPUT, { name: "columns", type: "list", required: false, about: "Column names." }, { name: "rows", type: "list", required: true, about: "A list of rows; each row is a list of cells." }],
  spec(args) {
    const title = titleOf(args);
    const t = tableOf(args, "Sheet1");
    return { slug: slugOf(title), ext: "csv", label: "CSV", counts: `${t.rows.length} row(s), ${Math.max(t.columns.length, ...t.rows.map((r) => r.length))} column(s)`, preview: { type: "table", rows: tableRows(t.rows, t.columns) }, make: async () => csvBytes(t) };
  },
});

const createExcel = createTool({
  id: "create_excel", title: "Create an Excel file", description: "Saves rows you give as an Excel (.xlsx) file in REO's reports folder. Asks first.", more: `${TABLE_NOTE} Give one table (columns and rows) or several in sheets (up to ${MAX_SHEETS}).`,
  inputs: [TITLE_INPUT, { name: "columns", type: "list", required: false, about: "Column names (one sheet)." }, { name: "rows", type: "list", required: false, about: "Rows (one sheet)." }, { name: "sheets", type: "list", required: false, about: "A list of {name, columns, rows} for several sheets." }],
  spec(args) {
    const title = titleOf(args);
    let tables: Table[];
    if (args["sheets"] !== undefined) {
      if (!Array.isArray(args["sheets"]) || args["sheets"].length === 0 || args["sheets"].length > MAX_SHEETS) throw new ToolRefusal(`sheets must be a list of 1 to ${MAX_SHEETS} sheets.`);
      tables = (args["sheets"] as unknown[]).map((s, i) => tableOf(s, `Sheet${i + 1}`));
    } else tables = [tableOf(args, "Sheet1")];
    const first = tables[0]!;
    return { slug: slugOf(title), ext: "xlsx", label: "Excel", counts: `${tables.length} sheet(s), ${tables.reduce((n, t) => n + t.rows.length, 0)} row(s)`, preview: { type: "table", rows: tableRows(first.rows, first.columns) }, make: () => xlsxBytes(tables) };
  },
});

const TEXT_NOTE = `Only the text you pass is written (up to ${MAX_DOC_TEXT_CHARS.toLocaleString("en-US")} characters); nothing is added. Saved in REO's reports folder under a name made from the title; an existing file is never replaced.`;

const createWord = createTool({
  id: "create_word", title: "Create a Word file", description: "Saves text you give as a Word (.docx) file in REO's reports folder. Asks first.", more: TEXT_NOTE, inputs: SECTION_INPUTS,
  spec(args) {
    const title = titleOf(args); const sections = sectionsOf(args);
    return { slug: slugOf(title), ext: "docx", label: "Word", counts: `${sections.reduce((n, s) => n + s.paragraphs.length + s.bullets.length, 0)} paragraph(s) or bullet(s)`, preview: textPreview(title, sections), make: () => docxBytes(title, sections) };
  },
});

const createPdf = createTool({
  id: "create_pdf", title: "Create a PDF file", description: "Saves text you give as a PDF file in REO's reports folder. Asks first.",
  more: `${TEXT_NOTE} The PDF uses a standard Latin font: a character outside it is written as "?".`, inputs: SECTION_INPUTS,
  spec(args) {
    const title = titleOf(args); const sections = sectionsOf(args);
    return { slug: slugOf(title), ext: "pdf", label: "PDF", counts: `${sections.reduce((n, s) => n + s.paragraphs.length + s.bullets.length, 0)} paragraph(s) or bullet(s)`, preview: textPreview(title, sections), make: () => pdfBytes(title, sections) };
  },
});

const createPptx = createTool({
  id: "create_pptx", title: "Create a PowerPoint file", description: "Saves slides you give as a PowerPoint (.pptx) file in REO's reports folder. Asks first.",
  more: `Only the slides you pass are written (up to ${MAX_SLIDES}, each with a title and up to ${MAX_BULLETS} bullets or some text); no slide is added for you. Plain slides with no pictures. Saved in REO's reports folder; an existing file is never replaced.`,
  inputs: [TITLE_INPUT, { name: "slides", type: "list", required: true, about: "A list of {title, bullets, text}." }],
  spec(args) {
    const title = titleOf(args); const slides = slidesOf(args);
    const text = slides.map((s, i) => `${i + 1}. ${s.title || "(no title)"}${s.bullets.length ? `\n${s.bullets.map((b) => `- ${b}`).join("\n")}` : ""}`).join("\n");
    return { slug: slugOf(title), ext: "pptx", label: "PowerPoint", counts: `${slides.length} slide(s)`, preview: { type: "text", text: redactSecrets(text).slice(0, PREVIEW_TEXT) }, make: () => pptxBytes(slides) };
  },
});

// ---------- preview_file ----------

/** Finds a file: a workspace path (<name>/folder/file), or a bare file name in the reports folder. */
function previewTarget(ctx: ToolCtx, args: Record<string, unknown>): { full: string; name: string } {
  const path = typeof args["path"] === "string" ? args["path"].trim() : "";
  const name = typeof args["name"] === "string" ? args["name"].trim() : "";
  if (path) { const r = resolveWorkspacePath(ctx, path); return { full: r.full, name: basename(r.full) }; }
  if (!name || /[\\/:\0]/.test(name) || name.startsWith(".")) throw new ToolRefusal('Give a "path" like reports/file.csv, or the "name" of a file in the reports folder.');
  let found: string | undefined;
  try { found = readdirSync(ctx.reportsDir).find((f) => f.toLowerCase() === name.toLowerCase()); } catch { /* no reports folder yet */ }
  if (!found) throw new ToolRefusal("There is no such file in the reports folder.");
  return { full: join(ctx.reportsDir, found), name: found };
}

const previewFile: ToolDef = {
  id: "preview_file", group: "documents", title: "Preview a file",
  description: "Shows a file in the chat as a card with a short look inside it.",
  more: "Works for CSV, Excel, Word, PDF, PowerPoint and text files from your repos, the scratch folder or the reports folder. Pictures and other files show only the name and size. Secret files are refused and secret-looking values are replaced.",
  inputs: [{ name: "path", type: "text", required: false, about: "<name>/folder/file" }, { name: "name", type: "text", required: false, about: "A file name in the reports folder." }],
  risk: "read", confirm: false,
  async run(args, ctx): Promise<ToolResult> {
    const { full, name } = previewTarget(ctx, args);
    const bytes = statSync(full).size;
    const ext = extname(name).toLowerCase();
    let preview: CardFileInfo["preview"];
    if (ext === ".pptx") {
      if (bytes > 10 * 1024 * 1024) throw new ToolRefusal("That file is larger than 10 MB, so it was not opened.");
      preview = { type: "text", text: redactSecrets(await pptxText(readFileSync(full))).slice(0, PREVIEW_TEXT) };
    } else if (/\.(?:png|jpe?g|gif|bmp|webp|svg|ico|zip|exe|dll|bin)$/.test(ext)) {
      preview = undefined;
    } else {
      const d = await readDocumentContent(full, name);
      if (d.rows && (d.kind === "csv" || d.kind === "xlsx" || d.kind === "ods")) preview = { type: "table", rows: tableRows(d.rows) };
      else if (d.text.trim()) preview = { type: "text", text: redactSecrets(d.text).slice(0, PREVIEW_TEXT) };
    }
    const card = fileCard(ctx, full, name, bytes, preview, name);
    return { ok: true, text: `${name}: ${bytes.toLocaleString("en-US")} bytes.`, card };
  },
};

export const DOCUMENT_TOOLS: ToolDef[] = [createCsv, createExcel, createWord, createPdf, createPptx, previewFile];
