// Chat tools, group "files": workspace limits, the read-only repo guardrail, confirmation and the patch rules.
// Temp folders only; no network.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";
import { FILE_TOOLS, lineDiff, MAX_DOC_BYTES, parseCsv, safeRegExp } from "../src/chat/actions/tools-files.ts";
import { makeToolCtx } from "../src/chat/actions/workspace.ts";
import type { ToolCtx, ToolDef } from "../src/chat/actions/tool-types.ts";
import { ToolRefusal } from "../src/chat/actions/tool-types.ts";
import { tmpCfg } from "./chat-helpers.ts";

const tool = (id: string): ToolDef => FILE_TOOLS.find((t) => t.id === id)!;

function setup(): { ctx: ToolCtx; repo: string } {
  const cfg = tmpCfg();
  const repo = mkdtempSync(join(tmpdir(), "reo-files-repo-"));
  mkdirSync(join(repo, "src"), { recursive: true });
  writeFileSync(join(repo, "src", "app.ts"), "export const answer = 42;\nconsole.log('hello');\n");
  writeFileSync(join(repo, "README.md"), "# Demo\nA made-up project.\n");
  writeFileSync(join(repo, ".env"), "TOKEN=not-real\n");
  mkdirSync(cfg.vaultDir, { recursive: true });
  cfg.repos = [{ id: "demo", path: repo } as never];
  return { ctx: makeToolCtx(cfg), repo };
}
const ok = async (id: string, args: Record<string, unknown>, ctx: ToolCtx): Promise<string> => { const r = await tool(id).run(args, ctx); assert.equal(r.ok, true); return r.text; };
const refused = async (id: string, args: Record<string, unknown>, ctx: ToolCtx, re: RegExp): Promise<void> => {
  await assert.rejects(async () => { const t = tool(id); if (t.prepare) await t.prepare(args, ctx); await t.run(args, { ...ctx, confirmed: true }); }, (e: unknown) => e instanceof ToolRefusal && re.test(e.message));
};

test("the file tools have the right risk and confirmation flags", () => {
  assert.deepEqual(FILE_TOOLS.map((t) => t.id), ["list_dir", "read_file", "read_document", "search_files", "write_file", "patch"]);
  for (const id of ["list_dir", "read_file", "read_document", "search_files"]) assert.deepEqual([tool(id).risk, tool(id).confirm], ["read", false], id);
  for (const id of ["write_file", "patch"]) assert.deepEqual([tool(id).risk, tool(id).confirm], ["changes-data", true], id);
  for (const t of FILE_TOOLS) assert.equal(t.group, "files");
});

test("list_dir and read_file work in a repo, and stay inside the workspace", async () => {
  const { ctx } = setup();
  assert.match(await ok("list_dir", {}, ctx), /demo\/[\s\S]*scratch\/[\s\S]*reports\//);
  const names = await ok("list_dir", { path: "demo" }, ctx);
  assert.match(names, /README\.md/);
  assert.doesNotMatch(names, /\.env/, "a secret file is not listed");
  assert.match(await ok("read_file", { path: "demo/src/app.ts" }, ctx), /answer = 42/);
  assert.match(await ok("read_file", { path: "demo/src/app.ts" }, ctx), /^\[Untrusted tool output\]/);
  for (const bad of ["demo/../../etc/passwd", "demo/src/../../x", "C:/Windows/win.ini", "C:\\Windows\\win.ini", "/etc/passwd", "../x", "nothere/file", "demo/.env", "scratch/../x", "scratch/.env"]) {
    await refused("read_file", { path: bad }, ctx, /./);
  }
});

test("scratch is readable and writable, and a write asks first", async () => {
  const { ctx } = setup();
  const args = { path: "scratch/notes/todo.txt", content: "one\ntwo\n" };
  const prep = await tool("write_file").prepare!(args, ctx);
  assert.match(prep.what, /Create scratch\/notes\/todo\.txt/);
  assert.match(prep.diff ?? "", /\+one/);
  // Not confirmed: nothing is written.
  const no = await tool("write_file").run(args, ctx);
  assert.equal(no.ok, false);
  assert.equal(existsSync(join(ctx.scratchDir, "notes", "todo.txt")), false);
  const yes = await tool("write_file").run(args, { ...ctx, confirmed: true });
  assert.equal(yes.ok, true);
  assert.equal(readFileSync(join(ctx.scratchDir, "notes", "todo.txt"), "utf8"), "one\ntwo\n");
  assert.equal(yes.card?.file?.savedAs, "scratch/notes/todo.txt");
  assert.doesNotMatch(JSON.stringify(yes.card), /[A-Za-z]:\\\\|\/tmp\//, "no absolute path in the card");
  assert.match(await ok("read_file", { path: "scratch/notes/todo.txt" }, ctx), /one\ntwo/);
  // Replacing shows a diff of what changes.
  const again = await tool("write_file").prepare!({ path: "scratch/notes/todo.txt", content: "one\nthree\n" }, ctx);
  assert.match(again.what, /Replace/);
  assert.match(again.diff ?? "", /-two/);
  assert.match(again.diff ?? "", /\+three/);
});

test("the read-only guardrail: nothing is written in a repo, the vault or the reports folder, and it is never offered", async () => {
  const { ctx, repo } = setup();
  for (const path of ["demo/new.txt", "demo/src/app.ts", "vault/note.md", "reports/x.txt", "elsewhere/x.txt", "C:/temp/x.txt", "../x.txt", "scratch"]) {
    await refused("write_file", { path, content: "hello" }, ctx, /./);
  }
  await refused("write_file", { path: "demo/src/app.ts", content: "x" }, ctx, /read only/);
  await refused("patch", { path: "demo/src/app.ts", old_text: "42", new_text: "43" }, ctx, /read only/);
  assert.match(readFileSync(join(repo, "src", "app.ts"), "utf8"), /42/);
  assert.equal(existsSync(join(repo, "new.txt")), false);
});

test("write_file refuses secret-looking names and text, and too much text", async () => {
  const { ctx } = setup();
  await refused("write_file", { path: "scratch/.env", content: "A=1" }, ctx, /keys or credentials/);
  await refused("write_file", { path: "scratch/id_rsa", content: "A=1" }, ctx, /keys or credentials/);
  const secret = "gh" + "p_" + "k3Jd9sLq2VxZb7NmQw4RtYh8UcFa1PeXo5Gi";
  await refused("write_file", { path: "scratch/a.txt", content: `token ${secret}` }, ctx, /secret/);
  await refused("write_file", { path: "scratch/a.txt", content: "x".repeat(1024 * 1024 + 1) }, ctx, /larger/);
  await refused("write_file", { path: "scratch/a.txt", content: "" }, ctx, /content/);
});

test("patch: once, replace_all, not found and ambiguous", async () => {
  const { ctx } = setup();
  mkdirSync(ctx.scratchDir, { recursive: true });
  writeFileSync(join(ctx.scratchDir, "p.txt"), "alpha\nbeta\nalpha\n");
  const file = join(ctx.scratchDir, "p.txt");
  await refused("patch", { path: "scratch/p.txt", old_text: "alpha", new_text: "gamma" }, ctx, /2 times/);
  await refused("patch", { path: "scratch/p.txt", old_text: "delta", new_text: "x" }, ctx, /not found/);
  await refused("patch", { path: "scratch/p.txt", old_text: "", new_text: "x" }, ctx, /old_text/);
  await refused("patch", { path: "scratch/missing.txt", old_text: "a", new_text: "b" }, ctx, /does not exist/);
  const once = await tool("patch").prepare!({ path: "scratch/p.txt", old_text: "beta", new_text: "BETA" }, ctx);
  assert.match(once.diff ?? "", /-beta/);
  assert.equal(readFileSync(file, "utf8"), "alpha\nbeta\nalpha\n", "prepare changes nothing");
  assert.equal((await tool("patch").run({ path: "scratch/p.txt", old_text: "beta", new_text: "BETA" }, ctx)).ok, false, "not confirmed");
  assert.equal(readFileSync(file, "utf8"), "alpha\nbeta\nalpha\n");
  const done = await tool("patch").run({ path: "scratch/p.txt", old_text: "beta", new_text: "BETA" }, { ...ctx, confirmed: true });
  assert.equal(done.ok, true);
  assert.equal(readFileSync(file, "utf8"), "alpha\nBETA\nalpha\n");
  const all = await tool("patch").run({ path: "scratch/p.txt", old_text: "alpha", new_text: "gamma", replace_all: true }, { ...ctx, confirmed: true });
  assert.match(all.text, /2 places/);
  assert.equal(readFileSync(file, "utf8"), "gamma\nBETA\ngamma\n");
});

test("search_files: regex and file_glob, secrets skipped, bad patterns refused", async () => {
  const { ctx } = setup();
  mkdirSync(ctx.scratchDir, { recursive: true });
  writeFileSync(join(ctx.scratchDir, "note.txt"), "the answer is 42\n");
  const all = await ok("search_files", { pattern: "answer\\s*(=|is)\\s*\\d+" }, ctx);
  assert.match(all, /demo\/src\/app\.ts:1/);
  assert.match(all, /scratch\/note\.txt:1/);
  const onlyTs = await ok("search_files", { pattern: "answer", file_glob: "*.ts" }, ctx);
  assert.match(onlyTs, /app\.ts/);
  assert.doesNotMatch(onlyTs, /note\.txt/);
  assert.doesNotMatch(await ok("search_files", { pattern: "TOKEN" }, ctx), /not-real/, "the .env file is never searched");
  assert.match(await ok("search_files", { pattern: "zzzz-nothing" }, ctx), /No matches/);
  await refused("search_files", { pattern: "(a+)+$" }, ctx, /repeats a repeat/);
  await refused("search_files", { pattern: "[" }, ctx, /not a valid/);
  await refused("search_files", { pattern: "x".repeat(300) }, ctx, /longer/);
  await refused("search_files", { pattern: "a", path: "demo/../.." }, ctx, /./);
  assert.throws(() => safeRegExp(""), ToolRefusal);
});

test("read_document: old .xls is refused honestly, big files are not opened, ods and csv are read", async () => {
  const { ctx } = setup();
  mkdirSync(ctx.scratchDir, { recursive: true });
  writeFileSync(join(ctx.scratchDir, "old.xls"), "not really");
  await refused("read_document", { path: "scratch/old.xls" }, ctx, /Save the file as \.xlsx or \.csv/);
  writeFileSync(join(ctx.scratchDir, "big.csv"), Buffer.alloc(MAX_DOC_BYTES + 1, 97));
  await refused("read_document", { path: "scratch/big.csv" }, ctx, /larger than/);
  writeFileSync(join(ctx.scratchDir, "t.csv"), 'name,qty\r\n"Box, large",3\r\nBag,5\r\n');
  assert.match(await ok("read_document", { path: "scratch/t.csv" }, ctx), /Box, large/);
  assert.deepEqual(parseCsv('a,b\n"x,y","he said ""hi"""\n'), [["a", "b"], ["x,y", 'he said "hi"']]);
  const zip = new JSZip();
  zip.file("content.xml", '<office:document-content><table:table table:name="Stock"><table:table-row><table:table-cell><text:p>Item</text:p></table:table-cell><table:table-cell><text:p>Count</text:p></table:table-cell></table:table-row><table:table-row><table:table-cell><text:p>Nut</text:p></table:table-cell><table:table-cell office:value-type="float"><text:p>7</text:p></table:table-cell></table:table-row></table:table></office:document-content>');
  writeFileSync(join(ctx.scratchDir, "s.ods"), await zip.generateAsync({ type: "nodebuffer" }));
  const ods = await ok("read_document", { path: "scratch/s.ods" }, ctx);
  assert.match(ods, /## Stock/);
  assert.match(ods, /Nut\t7/);
  writeFileSync(join(ctx.scratchDir, "bad.xlsx"), "not a zip");
  await refused("read_document", { path: "scratch/bad.xlsx" }, ctx, /could not be read/);
});

test("lineDiff marks changes, keeps context and is capped", () => {
  const d = lineDiff("a\nb\nc\nd\ne\nf\ng\nh\n", "a\nb\nc\nX\ne\nf\ng\nh\n", "scratch/x.txt");
  assert.match(d, /-d\n\+X/);
  assert.equal(lineDiff("same", "same", "x"), "(no changes)");
  assert.ok(lineDiff("", "line\n".repeat(5000), "x", 500).length < 600);
});
