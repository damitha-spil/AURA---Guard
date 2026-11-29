// XLSX and Word writers: a real zip with the expected parts, and no formula cells.
// (Written, not run: the owner has not cleared a test run for this change.)
import { test } from "node:test";
import assert from "node:assert/strict";
import { inflateRawSync } from "node:zlib";
import { docx, xlsx } from "../src/util/ooxml.ts";

/** Reads the entries of a zip this writer made, from its local headers. */
function entries(buf: Buffer): Map<string, string> {
  const out = new Map<string, string>();
  for (let at = 0; buf.readUInt32LE(at) === 0x04034b50;) {
    const size = buf.readUInt32LE(at + 18);
    const nameEnd = at + 30 + buf.readUInt16LE(at + 26);
    out.set(buf.toString("utf8", at + 30, nameEnd), inflateRawSync(buf.subarray(nameEnd, nameEnd + size)).toString("utf8"));
    at = nameEnd + size;
  }
  return out;
}

test("xlsx: text cells only, formula starts neutralised, XML escaped", () => {
  const sheet = entries(xlsx([["a", "=1+1", "<b> & c"]])).get("xl/worksheets/sheet1.xml")!;
  assert.ok(sheet.includes("'=1+1") && sheet.includes("&lt;b&gt; &amp; c"));
  assert.ok(!sheet.includes("<f>"));
});

test("docx: paragraphs, escaped text, no control characters", () => {
  const doc = entries(docx("# Title\nline <x>\u0001")).get("word/document.xml")!;
  assert.ok(doc.includes("Title") && doc.includes("line &lt;x&gt;<"));
  assert.equal((doc.match(/<w:p>/g) ?? []).length, 2);
});
