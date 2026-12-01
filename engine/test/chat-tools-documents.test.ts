// Chat tools, group "documents": each create_* asks first, saves only what it was given in the reports folder,
// never overwrites, and the file reads back. Temp folders only; no network.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";
import { DOCUMENT_TOOLS, guardCell, MAX_TABLE_ROWS, saveNewFile } from "../src/chat/actions/tools-documents.ts";
import { FILE_TOOLS } from "../src/chat/actions/tools-files.ts";
import { makeToolCtx } from "../src/chat/actions/workspace.ts";
import type { ToolCtx, ToolDef, ToolResult } from "../src/chat/actions/tool-types.ts";
import { ToolRefusal } from "../src/chat/actions/tool-types.ts";
import { tmpCfg } from "./chat-helpers.ts";

const tool = (id: string): ToolDef => [...DOCUMENT_TOOLS, ...FILE_TOOLS].find((t) => t.id === id)!;

function setup(): ToolCtx {
  const cfg = tmpCfg();
  const repo = mkdtempSync(join(tmpdir(), "reo-docs-repo-"));
  writeFileSync(join(repo, "notes.txt"), "plain notes\n");
  cfg.repos = [{ id: "demo", path: repo } as never];
  return makeToolCtx(cfg);
}
const make = async (id: string, args: Record<string, unknown>, ctx: ToolCtx): Promise<ToolResult> => {
  const t = tool(id);
  await t.prepare!(args, ctx);
  const r = await t.run(args, { ...ctx, confirmed: true });
  assert.equal(r.ok, true, r.text);
  return r;
};
const reads = async (ctx: ToolCtx, savedAs: string): Promise<string> => {
  const r = await tool("read_document").run({ path: savedAs.replace(/^reports\/files\//, "reports/") }, ctx);
  return r.text;
};

test("the document tools: groups, risk and confirmation", () => {
  assert.deepEqual(DOCUMENT_TOOLS.map((t) => t.id), ["create_csv", "create_excel", "create_word", "create_pdf", "create_pptx", "preview_file"]);
  for (const t of DOCUMENT_TOOLS) assert.equal(t.group, "documents");
  for (const id of ["create_csv", "create_excel", "create_word", "create_pdf", "create_pptx"]) assert.deepEqual([tool(id).risk, tool(id).confirm], ["changes-data", true], id);
  assert.deepEqual([tool("preview_file").risk, tool("preview_file").confirm], ["read", false]);
});

test("a create tool shows what it will save and writes nothing until confirmed", async () => {
  const ctx = setup();
  const args = { title: "Stock list", columns: ["item", "qty"], rows: [["nut", 4], ["bolt", 9]] };
  const prep = await tool("create_csv").prepare!(args, ctx);
  assert.match(prep.what, /CSV/);
  assert.match(prep.where, /reports folder/);
  assert.match(JSON.stringify(prep.sends), /stock-list-<id>\.csv/);
  const no = await tool("create_csv").run(args, ctx);
  assert.equal(no.ok, false);
  assert.equal(existsSync(ctx.reportsDir), false, "nothing is saved without the person's yes");
});

test("create_csv: only the given values, formula guard, quoting, and the card holds no absolute path", async () => {
  const ctx = setup();
  const r = await make("create_csv", { title: "Orders: May", columns: ["name", "note"], rows: [["=SUM(A1:A9)", 'say "hi", ok'], ["-5", "+cmd|x"], [12, null]] }, ctx);
  const file = r.card!.file!;
  assert.equal(file.kind, "csv");
  assert.match(file.savedAs, /^reports\/files\/orders-may-[0-9a-f]{6}\.csv$/);
  assert.doesNotMatch(JSON.stringify(r.card), /[A-Za-z]:\\\\|\/tmp\//);
  const text = readFileSync(join(ctx.reportsDir, file.name), "utf8");
  assert.ok(text.startsWith("\uFEFF"), "a byte order mark so Excel reads it as UTF-8");
  assert.match(text, /'=SUM\(A1:A9\)/, "a formula-looking cell is written as text");
  assert.match(text, /'\+cmd\|x/);
  assert.match(text, /"say ""hi"", ok"/);
  assert.match(text, /^-5,|\r\n-5,/m, "a plain number written as text is not touched");
  assert.equal(text.trim().split(/\r\n/).length, 4, "header plus three rows, nothing else");
  assert.equal(guardCell("=1+1"), "'=1+1");
  assert.equal(guardCell("-12.5"), "-12.5");
  assert.equal(file.preview?.type, "table");
});

test("nothing is made up: empty input is refused, caps hold", async () => {
  const ctx = setup();
  const refuse = async (id: string, args: Record<string, unknown>, re: RegExp): Promise<void> =>
    assert.rejects(async () => { await tool(id).prepare!(args, ctx); }, (e: unknown) => e instanceof ToolRefusal && re.test(e.message));
  await refuse("create_csv", { title: "x", rows: [] }, /make up values/);
  await refuse("create_csv", { title: "x" }, /make up values/);
  await refuse("create_csv", { rows: [["a"]] }, /title/);
  await refuse("create_csv", { title: "x", rows: [[{ nested: 1 }]] }, /cell/);
  await refuse("create_csv", { title: "x", rows: Array.from({ length: MAX_TABLE_ROWS + 1 }, () => ["a"]) }, /Too many rows/);
  await refuse("create_excel", { title: "x", sheets: [] }, /sheets/);
  await refuse("create_word", { title: "x", paragraphs: [] }, /make up content/);
  await refuse("create_pdf", { title: "x", sections: [{ heading: "only a heading" }] }, /make up content/);
  await refuse("create_pptx", { title: "x", slides: [] }, /make up content/);
  await refuse("create_pptx", { title: "x", slides: [{}] }, /empty/);
  assert.equal(existsSync(ctx.reportsDir), false);
});

test("create_excel: a real .xlsx that reads back, with text cells kept as text", async () => {
  const ctx = setup();
  const r = await make("create_excel", { title: "Stock", sheets: [{ name: "Parts", columns: ["item", "qty"], rows: [["nut", 4], ["=HYPERLINK(\"x\")", 9]] }, { name: "Parts", rows: [["second", true]] }] }, ctx);
  const name = r.card!.file!.name;
  const zip = await JSZip.loadAsync(readFileSync(join(ctx.reportsDir, name)));
  assert.ok(zip.file("xl/workbook.xml") && zip.file("xl/worksheets/sheet2.xml") && zip.file("[Content_Types].xml"));
  assert.doesNotMatch(await zip.file("xl/worksheets/sheet1.xml")!.async("string"), /<f>/, "no formula is ever written");
  const back = await reads(ctx, r.card!.file!.savedAs);
  assert.match(back, /## Parts\nitem\tqty\nnut\t4/);
  assert.match(back, /## Parts 2\nsecond\t1/, "the second sheet got its own name");
  assert.match(back, /'=HYPERLINK/);
  assert.equal(r.card!.file!.kind, "xlsx");
});

test("create_word and create_pdf read back as the same text; create_pptx reads back by preview_file", async () => {
  const ctx = setup();
  const input = { title: "Weekly note", sections: [{ heading: "Done", paragraphs: ["Checked the stock sheet."], bullets: ["Nut count", "Bolt count"] }, { heading: "Next", paragraphs: ["Order more bolts. Cost \u20ac12 \u4e2d"] }] };
  const word = await make("create_word", input, ctx);
  const wordBack = await reads(ctx, word.card!.file!.savedAs);
  assert.match(wordBack, /Weekly note/);
  assert.match(wordBack, /Checked the stock sheet\./);
  assert.match(wordBack, /\u2022 Nut count/);
  assert.equal(word.card!.file!.kind, "docx");

  const pdf = await make("create_pdf", input, ctx);
  assert.equal(readFileSync(join(ctx.reportsDir, pdf.card!.file!.name)).subarray(0, 5).toString(), "%PDF-");
  const pdfBack = await reads(ctx, pdf.card!.file!.savedAs);
  assert.match(pdfBack, /Weekly note/);
  assert.match(pdfBack, /Checked the stock sheet\./);
  assert.match(pdfBack, /Order more bolts/);
  assert.doesNotMatch(pdfBack, /\u4e2d/, "a character the standard font cannot draw is written as ?");

  const pptx = await make("create_pptx", { title: "Review", slides: [{ title: "Status", bullets: ["Stock counted", "No gaps"] }, { title: "Plan", text: "Order bolts" }] }, ctx);
  const zip = await JSZip.loadAsync(readFileSync(join(ctx.reportsDir, pptx.card!.file!.name)));
  for (const p of ["ppt/presentation.xml", "ppt/slides/slide2.xml", "ppt/theme/theme1.xml", "ppt/slideMasters/slideMaster1.xml", "ppt/slideLayouts/slideLayout1.xml"]) assert.ok(zip.file(p), p);
  const pv = await tool("preview_file").run({ name: pptx.card!.file!.name }, ctx);
  assert.equal(pv.card!.file!.preview?.type, "text");
  assert.match(JSON.stringify(pv.card!.file!.preview), /Slide 1[\s\S]*Status[\s\S]*Stock counted[\s\S]*Slide 2[\s\S]*Order bolts/);
});

test("a file is never overwritten, and the name never comes from the caller", async () => {
  const ctx = setup();
  const a = await make("create_csv", { title: "Same", rows: [["1"]] }, ctx);
  const b = await make("create_csv", { title: "Same", rows: [["2"]] }, ctx);
  assert.notEqual(a.card!.file!.name, b.card!.file!.name);
  assert.equal(readdirSync(ctx.reportsDir).length, 2);
  const evil = await make("create_csv", { title: "../../escape\\name", path: "/etc/x", rows: [["1"]] }, ctx);
  assert.match(evil.card!.file!.name, /^escape-name-[0-9a-f]{6}\.csv$/);
  assert.ok(existsSync(join(ctx.reportsDir, evil.card!.file!.name)));
  // saveNewFile uses the exclusive flag: a name that exists is skipped, never replaced.
  const before = readdirSync(ctx.reportsDir).length;
  const c = saveNewFile(ctx, "same", "csv", Buffer.from("x"));
  assert.equal(readdirSync(ctx.reportsDir).length, before + 1);
  assert.ok(c.name.startsWith("same-"));
});

test("preview_file: a workspace path or a report name; bad names and secret files are refused", async () => {
  const ctx = setup();
  const made = await make("create_csv", { title: "Pv", columns: ["a", "b"], rows: [["x", "y"]] }, ctx);
  const byName = await tool("preview_file").run({ name: made.card!.file!.name }, ctx);
  assert.deepEqual((byName.card!.file!.preview as { rows: string[][] }).rows, [["a", "b"], ["x", "y"]]);
  const byPath = await tool("preview_file").run({ path: `reports/${made.card!.file!.name}` }, ctx);
  assert.equal(byPath.card!.file!.name, made.card!.file!.name);
  const repoText = await tool("preview_file").run({ path: "demo/notes.txt" }, ctx);
  assert.match(JSON.stringify(repoText.card!.file!.preview), /plain notes/);
  assert.doesNotMatch(JSON.stringify(repoText.card), /[A-Za-z]:\\\\|\/tmp\//);
  mkdirSync(ctx.scratchDir, { recursive: true });
  writeFileSync(join(ctx.scratchDir, "pic.png"), Buffer.from([137, 80, 78, 71]));
  const pic = await tool("preview_file").run({ path: "scratch/pic.png" }, ctx);
  assert.equal(pic.card!.file!.preview, undefined, "a picture shows only name and size");
  for (const args of [{ name: "../x.csv" }, { name: "a/b.csv" }, { name: ".hidden" }, { name: "missing.csv" }, { path: "demo/../../x" }, { path: "C:/Windows/win.ini" }, {}]) {
    await assert.rejects(async () => { await tool("preview_file").run(args, ctx); }, (e: unknown) => e instanceof ToolRefusal, JSON.stringify(args));
  }
});
