// PDF writer and the PDF export: a valid file, text that reads back, non-Latin text, a small subset font.
// (Written, not run: the owner has not cleared a test run for this change.)
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractText, getDocumentProxy } from "unpdf";
import { PDFDocument } from "pdf-lib";
import { exportFile } from "../src/reports/export.ts";
import { cleanForPdf, makePdf } from "../src/util/pdf.ts";

const textOf = async (buf: Uint8Array): Promise<{ pages: number; text: string }> => {
  const pdf = await getDocumentProxy(new Uint8Array(buf));
  const t = await extractText(pdf, { mergePages: true });
  return { pages: pdf.numPages, text: t.text };
};

test("makePdf: header, trailer, loads again, text reads back with accents, Greek and Cyrillic", async () => {
  const bs = String.fromCharCode(92);
  const buf = await makePdf({
    title: "Report",
    blocks: [
      { type: "heading", text: "Item 1", level: 2 },
      { type: "fields", rows: [["Title", `Café Привет Ωμέγα <b>x</b> (a) ${bs}b`], ["Steps", "1. open\n2. click"]] },
    ],
  });
  assert.equal(buf.subarray(0, 5).toString("latin1"), "%PDF-");
  assert.ok(buf.subarray(-8).toString("latin1").includes("%%EOF"));
  await PDFDocument.load(buf); // parses its own cross-reference table and objects
  const { text } = await textOf(buf);
  for (const want of ["Café", "Привет", "Ωμέγα", "<b>x</b>", `(a) ${bs}b`, "Page 1 of 1"]) assert.ok(text.includes(want), want);
});

test("makePdf: long text wraps and paginates, with the page count on every page, and a subset font keeps the file small", async () => {
  const buf = await makePdf({ title: "Long", blocks: [{ type: "text", text: "word ".repeat(6000) }, { type: "text", text: "x".repeat(400) }] });
  const { pages, text } = await textOf(buf);
  assert.ok(pages >= 3);
  assert.ok(text.includes(`Page ${pages} of ${pages}`));
  assert.ok(buf.length < 150_000, `size ${buf.length}`); // the font file alone is about 600 KB
});

test("cleanForPdf: characters the font lacks become ?, control characters do not reach the file", () => {
  const has = (cp: number) => cp < 0x250;
  assert.equal(cleanForPdf("a\u0000b\u202e\u65e5\r\n\tc", has), "a b??\n    c");
});

test("exportFile: the PDF of a chat answer is saved and returned, and other kinds refuse formats they do not have", async () => {
  const root = mkdtempSync(join(tmpdir(), "reo-pdf-"));
  try {
    const r = await exportFile({ root } as never, { kind: "answer", format: "pdf", text: "# Title\nBody Привет" });
    assert.ok(r.filename.endsWith(".pdf") && r.path.includes(".artifacts"));
    const saved = readFileSync(r.path);
    assert.deepEqual(saved, Buffer.from(r.base64, "base64"));
    assert.ok((await textOf(saved)).text.includes("Привет"));
    await assert.rejects(() => exportFile({ root } as never, { kind: "answer", format: "csv", text: "x" }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
