import { test } from "node:test";
import assert from "node:assert/strict";
import { measureCode, type CodeMetrics, type SourceFile } from "../src/quality/metrics.ts";

function fn(metrics: CodeMetrics, name: string) {
  const found = metrics.functions.find((f) => f.name === name);
  assert.ok(found, `function ${name} not found`);
  return found;
}

const ONE = (path: string, lines: string[]): SourceFile[] => [{ path, text: lines.join("\n") }];

test("JS: hand-computed cyclomatic and nesting", () => {
  const lines = [
    "function f(a, b) {",
    "  if (a && b) {",
    "    return 1;",
    "  } else if (a || b) {",
    "    return 2;",
    "  }",
    "  for (const x of [1]) {",
    "    while (x) { break; }",
    "  }",
    "  switch (a) { case 1: break; case 2: break; default: break; }",
    "  try { g(); } catch (e) { }",
    "  return a ? 1 : 2;",
    "}",
  ];
  const m = measureCode(ONE("a.js", lines));
  const f = fn(m, "f");
  // if, &&, else-if (if), ||, for, while, case, case, catch, ternary = 10 decisions.
  assert.equal(f.cyclomatic, 11);
  // for > while is the deepest control nesting.
  assert.equal(f.maxNesting, 2);
  assert.equal(f.line, 1);
  assert.equal(f.endLine, 13);
  assert.equal(f.lines, 13);
  assert.equal(m.functionCount, 1);
});

test("JS: braces and keywords inside strings, templates, comments and regex are not counted", () => {
  const lines = [
    "function g(s) {",
    "  // if (x) { for while } {",
    '  const t = "if (a && b) { } ";',
    "  const u = `${s ? \"{\" : \"}\"} for ${ s || 'while' }`;",
    "  /* } else { case catch ?? */",
    "  return /[{}]if\\(/.test(s);",
    "}",
  ];
  const m = measureCode(ONE("g.ts", lines));
  const g = fn(m, "g");
  // Only the real ternary inside ${} and the real || count: 1 + 2.
  assert.equal(g.cyclomatic, 3);
  assert.equal(g.maxNesting, 0);
  assert.equal(g.endLine, 7);
});

test("JS: line numbers survive multi-line comments and templates; arrow functions are named", () => {
  const lines = [
    "/* first",
    "second */",
    "const s = `a",
    "b`;",
    "function late() {",
    "  return 1;",
    "}",
    "const add = (a, b) => {",
    "  if (a) return b;",
    "  return a;",
    "};",
  ];
  const m = measureCode(ONE("lines.js", lines));
  const late = fn(m, "late");
  assert.equal(late.line, 5);
  assert.equal(late.endLine, 7);
  assert.equal(late.cyclomatic, 1);
  const add = fn(m, "add");
  assert.equal(add.line, 8);
  assert.equal(add.endLine, 11);
  assert.equal(add.cyclomatic, 2);
});

test("TS: optional marker a?: is not a ternary, real ternary is", () => {
  const lines = ["function h(a?: number, b?: string) { return a ? 1 : 2; }"];
  const m = measureCode(ONE("h.ts", lines));
  assert.equal(fn(m, "h").cyclomatic, 2);
});

test("TSX: a function with a JSX ternary", () => {
  const lines = ["export function View() {", '  return <p>{a ? "x" : "y"}</p>;', "}"];
  const m = measureCode(ONE("view.tsx", lines));
  assert.equal(fn(m, "View").cyclomatic, 2);
});

test("TS: expression-bodied arrow is documented as not a function", () => {
  const lines = ["export const V = () => 1;"];
  const m = measureCode(ONE("v.ts", lines));
  assert.equal(m.functionCount, 0);
  assert.equal(m.status, "measured");
});

test("C#: hand-computed cyclomatic with verbatim, interpolated and raw strings", () => {
  const lines = [
    "public class A {",
    "  public int M(int x) {",
    "    if (x > 0 && x < 9) {",
    "      return x > 1 ? 1 : 2;",
    "    }",
    '    foreach (var c in "abc") { }',
    '    var s = @"if "" { while";',
    '    var r = $"{x} if {{ while";',
    '    var q = """',
    "      for { while",
    '      """;',
    "    switch (x) { case 1: break; case 2: break; }",
    "    try { } catch (System.Exception) { }",
    "    char ch = '{';",
    "    return x ?? 0;",
    "  }",
    "}",
  ];
  const m = measureCode(ONE("A.cs", lines));
  const f = fn(m, "M");
  // if, &&, ternary, foreach, case, case, catch, ?? = 8 decisions.
  assert.equal(f.cyclomatic, 9);
  assert.equal(f.maxNesting, 1);
  assert.equal(f.line, 2);
  assert.equal(f.endLine, 16);
  assert.equal(m.functionCount, 1);
});

test("Rust: hand-computed cyclomatic with raw strings, char literals, lifetimes and nested comments", () => {
  const lines = [
    "fn classify(x: i32, s: &str) -> u8 {",
    "    let c = 'a';",
    "    let lt: &'static str = \"if { while\";",
    '    let r = r#"match { if "quoted" "#;',
    "    if x > 0 && x < 10 {",
    "        return 1;",
    "    }",
    "    let f = || x + 1;",
    "    match x {",
    "        0 => 0,",
    "        1 | 2 => 1,",
    "        _ => 2,",
    "    }",
    "    /* outer /* nested if */ still comment */",
    "    while x > 3 { }",
    "    x as u8",
    "}",
  ];
  const m = measureCode(ONE("lib.rs", lines));
  const f = fn(m, "classify");
  // if, &&, three match arms, while = 6 decisions. Closure || is not counted.
  assert.equal(f.cyclomatic, 7);
  assert.equal(f.maxNesting, 1);
  assert.equal(f.line, 1);
  assert.equal(f.endLine, 17);
});

test("Rust: a logical || is counted", () => {
  const lines = ["fn ok(a: bool, b: bool) -> bool {", "    a || b", "}"];
  const m = measureCode(ONE("ok.rs", lines));
  assert.equal(fn(m, "ok").cyclomatic, 2);
});

test("duplicates across files: exact 12-line block, imports ignored, comments ignored", () => {
  const block: string[] = [];
  for (let k = 0; k < 12; k++) block.push(`const v${k} = seed * ${k};`);
  const importLine = 'import { seed } from "./seed.ts";';
  const a = [importLine, ...block, "// trailing comment"].join("\n");
  const b = [importLine, "// header", ...block.map((l) => "    " + l), ""].join("\n");
  const m = measureCode([
    { path: "a.ts", text: a },
    { path: "b.ts", text: b },
  ]);
  assert.equal(m.status, "measured");
  assert.equal(m.duplicates.length, 1);
  const block0 = m.duplicates[0];
  assert.ok(block0);
  assert.equal(block0.lines, 12);
  assert.deepEqual(block0.places, [
    { file: "a.ts", line: 2, endLine: 13 },
    { file: "b.ts", line: 3, endLine: 14 },
  ]);
  // Each file has 13 code lines (import + 12); 24 duplicated lines, counted once each.
  assert.equal(m.duplicatedLines, 24);
  assert.equal(m.duplicatedPct, 92.3);
});

test("duplicates: a shared run of 9 lines is below the 10-line window", () => {
  const block: string[] = [];
  for (let k = 0; k < 9; k++) block.push(`const v${k} = seed * ${k};`);
  const c = [...block, "const other = 1;"].join("\n");
  const d = [...block, "const other2 = 2;"].join("\n");
  const m = measureCode([
    { path: "c.ts", text: c },
    { path: "d.ts", text: d },
  ]);
  assert.equal(m.status, "measured");
  assert.equal(m.duplicates.length, 0);
  assert.equal(m.duplicatedLines, 0);
  // Code was measured and nothing is duplicated: 0 is a real result here.
  assert.equal(m.duplicatedPct, 0);
});

test("duplicates: overlapping repeats are not double counted", () => {
  const lines: string[] = [];
  for (let k = 0; k < 30; k++) lines.push("x = 1;");
  const m = measureCode(ONE("rep.ts", lines));
  assert.equal(m.duplicatedLines, 30);
  assert.equal(m.duplicatedPct, 100);
  for (const block of m.duplicates) {
    assert.ok(block.lines >= 10);
  }
});

test("empty input is not_measured with null percentage", () => {
  const m = measureCode([]);
  assert.equal(m.status, "not_measured");
  assert.equal(m.duplicatedPct, null);
  assert.equal(m.filesMeasured, 0);
  assert.equal(m.codeLines, 0);
  assert.ok(m.notes.length > 0);
});

test("only unsupported files is not_measured, and counted", () => {
  const m = measureCode([{ path: "notes.py", text: "print(1)" }]);
  assert.equal(m.status, "not_measured");
  assert.equal(m.duplicatedPct, null);
  assert.equal(m.filesUnsupported, 1);
});

test("an empty supported file is measured with no code lines and null percentage", () => {
  const m = measureCode([{ path: "empty.ts", text: "" }]);
  assert.equal(m.status, "measured");
  assert.equal(m.filesMeasured, 1);
  assert.equal(m.codeLines, 0);
  assert.equal(m.duplicatedPct, null);
});

test("unsupported files next to supported ones are skipped and counted", () => {
  const m = measureCode([
    { path: "x.py", text: "def f(): pass" },
    { path: "x.cs", text: "class X { void Y() { } }" },
  ]);
  assert.equal(m.status, "measured");
  assert.equal(m.filesUnsupported, 1);
  assert.equal(m.filesMeasured, 1);
  assert.equal(fn(m, "Y").cyclomatic, 1);
});

test("pathological: 128 KB single line finishes fast for each language", () => {
  // expect: "measured" when brackets balance; "partial" when they do not (the file is named in notes).
  const cases: { path: string; text: string; expect: "measured" | "partial" }[] = [
    { path: "p.js", text: "{".repeat(131072), expect: "partial" },
    { path: "p.ts", text: "a ? ".repeat(26214), expect: "measured" },
    { path: "p.js", text: "/".repeat(131072), expect: "measured" },
    { path: "p.js", text: "`${".repeat(32768), expect: "partial" },
    { path: "p.cs", text: "'".repeat(131072), expect: "measured" },
    { path: "p.cs", text: '"'.repeat(131072), expect: "measured" },
    { path: "p.rs", text: "/*".repeat(65536), expect: "measured" },
    { path: "p.rs", text: "'a".repeat(65536), expect: "measured" },
    { path: "p.rs", text: "r#".repeat(65536), expect: "measured" },
    { path: "p.js", text: "function f() {".repeat(9362), expect: "partial" },
    { path: "p.js", text: "(".repeat(131072) + "a ? b : c", expect: "partial" },
  ];
  for (const c of cases) {
    const start = Date.now();
    const m = measureCode([{ path: c.path, text: c.text }]);
    const elapsed = Date.now() - start;
    assert.equal(m.status, c.expect, c.path);
    assert.ok(elapsed < 2000, `${c.path} took ${elapsed} ms`);
  }
});

test("pathological: many functions give a capped list and a full count", () => {
  // Every brace is unclosed, so the file is partial, and the count still covers all functions.
  const text = "function f() {".repeat(9362);
  const m = measureCode([{ path: "many.js", text }]);
  assert.equal(m.functionCount, 9362);
  assert.equal(m.functions.length, 50);
  assert.equal(m.status, "partial");
  assert.ok(m.notes.some((note) => note.includes("many.js")));
  assert.ok(m.notes.some((note) => note.includes("worst of 9362")));
});

test("caps that drop files make the result partial", () => {
  const files: SourceFile[] = [];
  for (let k = 0; k < 2001; k++) files.push({ path: `f${k}.ts`, text: "const a = 1;" });
  const m = measureCode(files);
  assert.equal(m.status, "partial");
  assert.equal(m.filesMeasured, 2000);
  assert.ok(m.notes.some((note) => note.includes("not measured")));
});

test("notes always say the figures are approximate", () => {
  const m = measureCode(ONE("a.js", ["const a = 1;"]));
  assert.ok(m.notes.some((note) => note.includes("approximate")));
  const none = measureCode([]);
  assert.ok(none.notes.some((note) => note.includes("approximate")));
});

test("TS headers: destructuring, object return types, generics, unions and methods find the real body", () => {
  const lines = [
    "export function pick({ a = {}, b }: { a?: { x: number }; b: string }): { a: string } {", // 1
    "  if (b) return { a: b };", // 2
    '  return { a: "" };', // 3
    "}", // 4
    "const f = ({ x, y }: { x: number; y: number }): number => {", // 5
    "  return x ? y : 0;", // 6
    "};", // 7
    "class K {", // 8
    "  run<T>(v: T): Promise<{ ok: boolean }> {", // 9
    "    return v ? Promise.resolve({ ok: true }) : Promise.reject(new Error());", // 10
    "  }", // 11
    "}", // 12
    "function g<T extends { id: number }>(x: T): T | undefined {", // 13
    "  return x.id ? x : undefined;", // 14
    "}", // 15
    "function u(v: number): { ok: true } | { ok: false } {", // 16
    "  if (v) return { ok: true };", // 17
    "  return { ok: false };", // 18
    "}", // 19
  ];
  const m = measureCode(ONE("headers.ts", lines));
  const pick = fn(m, "pick");
  assert.deepEqual([pick.line, pick.endLine, pick.cyclomatic], [1, 4, 2]);
  const f = fn(m, "f");
  assert.deepEqual([f.line, f.endLine, f.cyclomatic], [5, 7, 2]);
  const run = fn(m, "run");
  assert.deepEqual([run.line, run.endLine, run.cyclomatic], [9, 11, 2]);
  assert.equal(fn(m, "g").cyclomatic, 2);
  assert.equal(fn(m, "u").endLine, 19);
  assert.equal(m.functions.filter((x) => x.name === "K").length, 0, "class is not a function");
  assert.equal(m.status, "measured");
});

test("TS: a default-parameter arrow is its own function; decisions go to the innermost one", () => {
  const lines = [
    "function d(cb = () => { if (x) return 1; return 2; }): number {", // 1
    "  return cb();", // 2
    "}", // 3
  ];
  const m = measureCode(ONE("defaults.ts", lines));
  const outer = fn(m, "d");
  assert.equal(outer.cyclomatic, 1);
  const inner = fn(m, "cb");
  assert.equal(inner.cyclomatic, 2, "the arrow is named by its default-parameter name");
});

test("JSX: apostrophes and // in text are not code; braces inside JSX count", () => {
  const lines = [
    "export function J(a: boolean) {", // 1
    '  return <p>it\'s {a ? "yes" : "no"} // still text</p>;', // 2
    "}", // 3
    "export function K(items: number[]) {", // 4
    "  return <ul>{items.map((x) => { if (x) return 1; return 0; })}</ul>;", // 5
    "}", // 6
    "export function R(y: string, z: boolean) {", // 7
    '  return <a href={`x${y ? "1" : "2"}`} title="it\'s">{z && <b />}</a>;', // 8
    "}", // 9
  ];
  const m = measureCode(ONE("view.tsx", lines));
  assert.equal(fn(m, "J").cyclomatic, 2, "ternary in JSX braces counts");
  assert.equal(fn(m, "J").endLine, 3);
  assert.equal(fn(m, "K").cyclomatic, 1, "arrow inside JSX braces is its own function");
  const arrow = m.functions.find((x) => x.name === "(anonymous)" && x.line === 5);
  assert.ok(arrow, "arrow in JSX found");
  assert.equal(arrow.cyclomatic, 2);
  assert.equal(arrow.maxNesting, 0);
  assert.equal(fn(m, "R").cyclomatic, 3, "template ternary in an attribute (+1) and && in JSX braces (+1)");
});

test("JSX: a control block inside a nested arrow keeps its nesting for that arrow", () => {
  const lines = [
    "export function App() {", // 1
    "  const h = () => {", // 2
    "    if (ok) {", // 3
    "      go();", // 4
    "    }", // 5
    "  };", // 6
    "  return <div>{h()}</div>;", // 7
    "}", // 8
  ];
  const m = measureCode(ONE("app.tsx", lines));
  assert.equal(fn(m, "h").maxNesting, 1);
  assert.equal(fn(m, "App").maxNesting, 0, "App has no control block of its own");
});

test("literals: decisions inside template ${} count; trailing comments do not change duplication", () => {
  const lines = [
    "function t(a: boolean, b: string) {",
    '  const s = `${a ? "x" : "y"} and ${b || "z"}`;',
    "  return s;",
    "}",
  ];
  const m = measureCode(ONE("tpl.ts", lines));
  assert.equal(fn(m, "t").cyclomatic, 3);

  const block = (note: string): string => {
    const out: string[] = [];
    for (let k = 0; k < 11; k++) out.push(`const v${k} = seed * ${k}; // ${note}${k}`);
    return out.join("\n");
  };
  const dup = measureCode([
    { path: "x.ts", text: block("first") },
    { path: "y.ts", text: block("second") },
  ]);
  assert.equal(dup.duplicates.length, 1, "same code with different comments is a duplicate");
  assert.equal(dup.duplicates[0]?.lines, 11);
  assert.equal(dup.duplicatedLines, 22);
});

test("brackets that do not balance make the result partial and name the file", () => {
  const ok = "function fine() {\n  return 1;\n}";
  const broken = "function broken() {\n  if (x) {\n}";
  const m = measureCode([
    { path: "ok.ts", text: ok },
    { path: "broken.ts", text: broken },
  ]);
  assert.equal(m.status, "partial");
  const note = m.notes.find((n) => n.includes("did not balance"));
  assert.ok(note, "a note names the unbalanced file");
  assert.ok(note.includes("broken.ts"));
  assert.ok(!note.includes("ok.ts"));

  const unclosedTemplate = measureCode([{ path: "tpl.js", text: "const s = `a ${b\nconst t = 1;" }]);
  assert.equal(unclosedTemplate.status, "partial");
});

test("C#: multi-line header, where clause, attribute, nullable and expression body", () => {
  const lines = [
    "public class Repo {", // 1
    "  [Fact]", // 2
    "  public async Task<T?> FindAsync<T>(", // 3
    "      int id,", // 4
    "      CancellationToken token = default)", // 5
    "      where T : class, new()", // 6
    "  {", // 7
    "    if (id > 0) { return null; }", // 8
    "    return null;", // 9
    "  }", // 10
    "  public int Expr(int x) => x > 0 ? 1 : 2;", // 11
    "  public T? Get<T>(T? x) where T : struct { return x ?? default; }", // 12
    "}", // 13
  ];
  const m = measureCode(ONE("Repo.cs", lines));
  const find = fn(m, "FindAsync");
  assert.deepEqual([find.line, find.endLine, find.cyclomatic], [3, 10, 2]);
  assert.equal(m.functionCount, 2, "expression-bodied member is not a function");
  assert.equal(fn(m, "Get").cyclomatic, 2, "?? counts");
  assert.equal(m.status, "measured");
});

test("Rust: multi-line header with where clause, match guards and nested if", () => {
  const lines = [
    "impl Store {", // 1
    "    #[allow(dead_code)]", // 2
    "    pub fn load<T, E>(", // 3
    "        &self,", // 4
    "        key: &str,", // 5
    "    ) -> Result<Option<T>, E>", // 6
    "    where", // 7
    "        T: Clone + Default,", // 8
    "        E: std::fmt::Debug,", // 9
    "    {", // 10
    "        match self.get(key) {", // 11
    "            Some(v) if v.is_empty() => None,", // 12
    "            Some(v) => Some(v),", // 13
    "            None => if self.flag { None } else { None },", // 14
    "        }", // 15
    "    }", // 16
    "}", // 17
  ];
  const m = measureCode(ONE("store.rs", lines));
  const load = fn(m, "load");
  assert.deepEqual([load.line, load.endLine], [3, 16]);
  // match guard if (1), arms (3), the if expression (1) = 5 decisions.
  assert.equal(load.cyclomatic, 6);
  assert.equal(load.maxNesting, 2, "match block, then the if expression inside it");
});

test("Rust: a closure with || is not counted, a logical || is", () => {
  const lines = ["fn run(a: bool) -> bool {", "    let f = || a;", "    f() || a", "}"];
  const m = measureCode(ONE("run.rs", lines));
  assert.equal(fn(m, "run").cyclomatic, 2);
});
