// Invented sample files for QA Lab flows. No real customer, supplier or order is used: every name and number
// below is made up. Written into <repo>/qa/fixtures/generated/ (git-ignored); the folder is on the upload
// allow list of qa/forbidden-actions.json.

import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const FIXTURE_SUBDIR = join("qa", "fixtures", "generated");
export const SAMPLE_CUSTOMER = "Sample Glass Co";
export const SAMPLE_PO = "PO-LAB-0001";

const esc = (s: string): string => s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");

/** Text lines as PDF drawing operators (Helvetica, 12 pt), top of the page down. */
export function textOps(lines: string[], x = 50, top = 790, lead = 16): string {
  return lines.map((l, i) => `BT /F1 12 Tf ${x} ${top - i * lead} Td (${esc(l)}) Tj ET`).join("\n");
}

/** A one-page PDF (A4) with the given content stream. Valid cross-reference table, Helvetica font. */
export function makePdf(content: string): Buffer {
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 5 0 R /Resources << /Font << /F1 4 0 R >> >> >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${Buffer.byteLength(content, "latin1")} >>\nstream\n${content}\nendstream`,
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out, "latin1"));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

export const SAMPLE_ORDER_LINES = [
  `${SAMPLE_CUSTOMER}`,
  `Purchase order ${SAMPLE_PO}`,
  "Please supply:",
  "1) 4 pcs 6 mm clear toughened glass, 1200 x 800 mm",
  "2) 2 pcs 10 mm clear toughened glass, 1100 x 1800 mm",
  "3) 1 pc arch top shape, width 900 mm, height 1200 mm, 8 mm clear",
  "Delivery next Friday. Thank you.",
];

export function sampleOrderPdf(): Buffer { return makePdf(textOps(SAMPLE_ORDER_LINES)); }

export function sampleOrderEmail(): string {
  return [
    "From: buyer@sample-glass.invalid", "To: orders@fabricator.invalid", `Subject: ${SAMPLE_PO} new order`, "", `Hello,`, "",
    ...SAMPLE_ORDER_LINES.slice(2), "", `Regards, ${SAMPLE_CUSTOMER}`, "",
  ].join("\r\n");
}
export function sampleOrderText(): string {
  return [`${SAMPLE_CUSTOMER}, ${SAMPLE_PO}`, ...SAMPLE_ORDER_LINES.slice(3, 6)].join("\n");
}

export interface FixtureFile { name: string; path: string; bytes: number; sha256: string }

/** Writes the sample files under `<root>/qa/fixtures/generated/` (or `dir`). Same bytes every time. */
export function writeFixtures(root: string, dir = join(root, FIXTURE_SUBDIR)): { dir: string; files: FixtureFile[] } {
  mkdirSync(dir, { recursive: true });
  const set: [string, Buffer][] = [
    ["sample-order.pdf", sampleOrderPdf()],
    ["sample-order.eml", Buffer.from(sampleOrderEmail(), "utf8")],
    ["sample-order.txt", Buffer.from(sampleOrderText(), "utf8")],
  ];
  const files = set.map(([name, buf]) => {
    const path = join(dir, name);
    writeFileSync(path, buf);
    return { name, path, bytes: buf.length, sha256: createHash("sha256").update(buf).digest("hex") };
  });
  return { dir, files };
}
