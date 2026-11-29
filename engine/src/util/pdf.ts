// PDF writer for the exports. pdf-lib (MIT) builds the file; @pdf-lib/fontkit (MIT) lets it embed a TrueType
// font as a subset, so each PDF carries only the glyphs it uses. The font is Noto Sans (SIL OFL 1.1) kept in
// engine/fonts with its licence. It covers Latin, Greek and Cyrillic (so accents and Cyrillic render). A
// character the font has no glyph for is written as "?"; scripts that need shaping (Arabic, Indic, Sinhala)
// and CJK are not covered. Text is drawn as plain text: nothing is read as HTML or markup.

import { readFileSync } from "node:fs";
import fontkit from "@pdf-lib/fontkit";
import { PDFDocument, rgb, type PDFFont, type PDFPage } from "pdf-lib";

export type PdfBlock =
  | { type: "heading"; text: string; level?: 1 | 2 | 3 }
  | { type: "text"; text: string }
  /** One record as aligned "label  value" lines (labels in one column, values wrapped under each other). */
  | { type: "fields"; rows: [label: string, value: string][] }
  /** Rows as aligned text columns (monospace-style alignment by measured width). Use for short cells. */
  | { type: "table"; head: string[]; rows: string[][] };

export interface PdfInput { title: string; subtitle?: string; blocks: PdfBlock[] }

const PAGE_W = 595.28; // A4
const PAGE_H = 841.89;
const MARGIN = 50;
const BODY = 10;
const LEAD = 1.4;
const MAX_PAGES = 400;

let fontBytes: { regular: Buffer; bold: Buffer } | undefined;
function loadFonts() {
  fontBytes ??= {
    regular: readFileSync(new URL("../../fonts/NotoSans-Regular.ttf", import.meta.url)),
    bold: readFileSync(new URL("../../fonts/NotoSans-Bold.ttf", import.meta.url)),
  };
  return fontBytes;
}

/** Characters the font cannot draw become "?"; control characters become spaces (newlines are kept). */
export function cleanForPdf(text: string, has: (cp: number) => boolean): string {
  let out = "";
  for (const ch of text.normalize("NFC")) {
    const cp = ch.codePointAt(0)!;
    if (ch === "\n") out += ch;
    else if (ch === "\r") continue;
    else if (ch === "\t") out += "    ";
    else if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0) || cp === 0x200b || cp === 0xfeff) out += cp === 0x200b || cp === 0xfeff ? "" : " ";
    else if (cp >= 0xd800 && cp <= 0xdfff) out += "?";
    else out += has(cp) ? ch : "?";
  }
  return out;
}

export async function makePdf(input: PdfInput): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const bytes = loadFonts();
  const regular = await doc.embedFont(bytes.regular, { subset: true });
  const bold = await doc.embedFont(bytes.bold, { subset: true });
  // The font's full code point list (not just the subset that ends up in the file).
  const covered = new Set(regular.getCharacterSet());
  const hasGlyph = (cp: number) => covered.has(cp);
  const clean = (s: string) => cleanForPdf(s, hasGlyph);

  doc.setTitle(clean(input.title));
  doc.setProducer("SPIL REO");
  doc.setCreator("SPIL REO");
  doc.setCreationDate(new Date());

  const black = rgb(0.1, 0.1, 0.12);
  const grey = rgb(0.4, 0.4, 0.45);
  const pages: PDFPage[] = [];
  let page!: PDFPage;
  let y = 0;
  const newPage = () => {
    if (pages.length >= MAX_PAGES) throw new Error(`The PDF would pass ${MAX_PAGES} pages; export fewer items.`);
    page = doc.addPage([PAGE_W, PAGE_H]);
    pages.push(page);
    y = PAGE_H - MARGIN;
  };
  newPage();

  const width = (f: PDFFont, s: string, size: number) => f.widthOfTextAtSize(s, size);
  const usable = PAGE_W - 2 * MARGIN;

  /** Wraps one paragraph (no newlines) to the width, breaking inside a word only if one word is too long. */
  const wrap = (f: PDFFont, text: string, size: number, maxW: number): string[] => {
    const lines: string[] = [];
    let line = "";
    const push = () => { lines.push(line.replace(/\s+$/, "")); line = ""; };
    for (const word of text.split(/(?<=\s)/)) {
      if (width(f, line + word.replace(/\s+$/, ""), size) <= maxW) { line += word; continue; }
      if (line) push();
      let rest = word;
      while (width(f, rest.replace(/\s+$/, ""), size) > maxW) {
        let n = 1;
        const chars = [...rest];
        while (n < chars.length && width(f, chars.slice(0, n + 1).join(""), size) <= maxW) n++;
        lines.push(chars.slice(0, n).join(""));
        rest = chars.slice(n).join("");
      }
      line = rest;
    }
    if (line || !lines.length) push();
    return lines;
  };

  const need = (h: number) => { if (y - h < MARGIN + 20) newPage(); };
  const line = (f: PDFFont, s: string, size: number, x: number, color = black) => {
    if (s) page.drawText(s, { x, y: y - size, size, font: f, color });
    y -= size * LEAD;
  };
  const paragraph = (f: PDFFont, text: string, size: number, x = MARGIN, maxW = usable, color = black) => {
    for (const para of clean(text).split("\n")) {
      for (const l of wrap(f, para, size, maxW)) { need(size * LEAD); line(f, l, size, x, color); }
    }
  };

  // Title block
  paragraph(bold, input.title, 18);
  if (input.subtitle) paragraph(regular, input.subtitle, 9, MARGIN, usable, grey);
  y -= 8;

  for (const b of input.blocks) {
    if (b.type === "heading") {
      const size = b.level === 3 ? 11 : b.level === 2 ? 12.5 : 14;
      y -= 6;
      need(size * LEAD * 2);
      paragraph(bold, b.text, size);
      y -= 2;
    } else if (b.type === "text") {
      paragraph(regular, b.text, BODY);
      y -= 4;
    } else if (b.type === "fields") {
      const labels = b.rows.map(([l]) => clean(l));
      const labelW = Math.min(usable * 0.3, Math.max(...labels.map((l) => width(bold, l, BODY)), 30) + 10);
      b.rows.forEach(([, value], i) => {
        const vlines = clean(value).split("\n").flatMap((p) => wrap(regular, p, BODY, usable - labelW));
        need(BODY * LEAD * Math.min(vlines.length, 3));
        const lab = wrap(bold, labels[i]!, BODY, labelW - 6);
        const rows = Math.max(vlines.length, lab.length);
        for (let r = 0; r < rows; r++) {
          need(BODY * LEAD);
          const yy = y;
          if (lab[r]) line(bold, lab[r]!, BODY, MARGIN, grey);
          y = yy;
          line(regular, vlines[r] ?? "", BODY, MARGIN + labelW);
        }
      });
      y -= 8;
    } else {
      // Aligned text columns: each column is as wide as its widest cell, capped; long cells wrap inside it.
      const all = [b.head, ...b.rows].map((r) => r.map(clean));
      const cols = b.head.length;
      const natural = Array.from({ length: cols }, (_, c) => Math.max(...all.map((r) => width(regular, (r[c] ?? "").split("\n")[0] ?? "", 9))) + 10);
      const total = natural.reduce((a, n) => a + n, 0);
      const colW = total <= usable ? natural : natural.map((n) => Math.max(40, (n / total) * usable));
      all.forEach((r, ri) => {
        const cells = r.map((cell, c) => cell.split("\n").flatMap((p) => wrap(ri === 0 ? bold : regular, p, 9, (colW[c] ?? 40) - 6)));
        const h = Math.max(...cells.map((c) => c.length));
        need(9 * LEAD * Math.min(h, 4));
        for (let k = 0; k < h; k++) {
          need(9 * LEAD);
          const yy = y;
          let x = MARGIN;
          cells.forEach((c, ci) => { y = yy; if (c[k]) line(ri === 0 ? bold : regular, c[k]!, 9, x); x += colW[ci] ?? 40; });
          y = yy - 9 * LEAD;
        }
        y -= 2;
      });
      y -= 6;
    }
  }

  const total = pages.length;
  pages.forEach((p, i) => {
    const label = `Page ${i + 1} of ${total}`;
    p.drawText(label, { x: PAGE_W - MARGIN - width(regular, label, 8), y: MARGIN - 20, size: 8, font: regular, color: grey });
    p.drawText("SPIL REO", { x: MARGIN, y: MARGIN - 20, size: 8, font: regular, color: grey });
  });
  return Buffer.from(await doc.save());
}
