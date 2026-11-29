// Rules of the Code Quality Refactor tab (web/src/components/app/quality/refactor-model.ts) and the wiring that
// keeps the old Code Review page working. The tab is read-only: it lists saved results and copies a CLI command.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const web = join(import.meta.dirname, "..", "..", "web");
const engine = join(import.meta.dirname, "..");
// Loaded by path: web/ is outside the engine's TypeScript project.
const r = (await import(pathToFileURL(join(web, "src", "components", "app", "quality", "refactor-model.ts")).href)) as Any;
const readWeb = (...parts: string[]): string => readFileSync(join(web, "src", ...parts), "utf8");

const fn = (name: string, file: string, line: number, lines: number, cyclomatic: number) => ({
  name,
  file,
  line,
  endLine: line + lines - 1,
  lines,
  cyclomatic,
  maxNesting: 1,
});

const metrics = (over: Any = {}): Any => ({
  status: "measured",
  filesMeasured: 2,
  filesUnsupported: 0,
  codeLines: 200,
  functions: [],
  functionCount: 0,
  complexOver: 0,
  longOver: 0,
  duplicatedLines: 0,
  duplicatedPct: 0,
  duplicates: [],
  notes: [],
  ...over,
});

test("limits: the screen's copies match the engine's metrics limits", () => {
  const src = readFileSync(join(engine, "src", "quality", "metrics.ts"), "utf8");
  const num = (name: string): number => Number(new RegExp(`const ${name} = (\\d+);`).exec(src)?.[1]);
  assert.equal(r.COMPLEX_OVER, num("CYCLOMATIC_LIMIT"));
  assert.equal(r.LONG_OVER, num("LONG_FUNCTION_LINES"));
  assert.equal(r.FUNCTIONS_SHOWN, num("MAX_FUNCTIONS_REPORTED"));
  assert.equal(r.DUPLICATES_SHOWN, num("MAX_DUPLICATE_BLOCKS_REPORTED"));
});

test("candidates: complex is over the limit, long is over the line limit, and both limits are strict", () => {
  const m = metrics({
    functions: [fn("edge", "src/a.ts", 1, 20, 15), fn("both", "src/b.ts", 3, 88, 16), fn("long", "src/c.ts", 5, 81, 2), fn("fine", "src/d.ts", 7, 80, 3)],
    functionCount: 4,
    complexOver: 1,
    longOver: 2,
  });
  const v = r.refactorView({ status: "measured", value: m });
  assert.equal(v.usable, true);
  assert.deepEqual(v.complex.map((f: Any) => f.name), ["both"]);
  assert.deepEqual(v.long.map((f: Any) => f.name), ["both", "long"], "longest first");
  assert.equal(v.complexCount, 1);
  assert.equal(v.longCount, 2);
  assert.equal(v.functionsCapped, false);
});

test("not measured: a missing or failed section gives no list, so nothing reads as clean", () => {
  const m = metrics({ functions: [fn("big", "src/b.ts", 1, 200, 40)], functionCount: 1, complexOver: 1, longOver: 1 });
  for (const section of [
    { status: "not_measured", value: null },
    { status: "failed", value: m },
    { status: "measured", value: null },
  ]) {
    const v = r.refactorView(section);
    assert.equal(v.usable, false, JSON.stringify(section));
    assert.deepEqual(v.complex, []);
    assert.deepEqual(v.long, []);
    assert.deepEqual(v.duplicates, []);
    assert.match(r.emptyListText("Complex functions", v, section.status, 0), /not measured/);
  }
});

test("empty lists: a measured empty list says so, and a partial one says some code was not fully measured", () => {
  const measured = r.refactorView({ status: "measured", value: metrics() });
  const text = r.emptyListText("Long functions", measured, "measured", 0);
  assert.match(text, /None found in the measured files/);
  const partial = r.refactorView({ status: "partial", value: metrics({ status: "partial" }) });
  const partialText = r.emptyListText("Long functions", partial, "partial", 0);
  assert.match(partialText, /Some code was not fully measured/);
  for (const t of [text, partialText]) assert.doesNotMatch(t, /\bclean\b|no problems|passed|looks good/i);
});

test("empty lists: a non-zero count never reads as none, even when the saved list has no row", () => {
  // Functions are saved worst-complexity first and capped, so a long but simple function can be missing from the list.
  const v = r.refactorView({ status: "measured", value: metrics({ functions: [fn("tangled", "src/t.ts", 1, 30, 30)], functionCount: 60, longOver: 1 }) });
  assert.deepEqual(v.long, []);
  const text = r.emptyListText("Long functions", v, "measured", 1);
  assert.doesNotMatch(text, /None found/);
  assert.match(text, /saved list has no row/);
});

test("capped lists: a shortened function list or a full duplicate list is said out loud; counts are not capped", () => {
  const few = r.refactorView({ status: "measured", value: metrics({ functions: [fn("a", "src/a.ts", 1, 90, 2)], functionCount: 60 }) });
  assert.equal(few.functionsCapped, true);
  assert.match(r.cappedText(few) ?? "", /may be missing/);
  const dups = Array.from({ length: 20 }, (_, i) => ({ hash: `h${i}`, lines: 10, places: [{ file: "src/a.ts", line: i, endLine: i + 9 }] }));
  const full = r.refactorView({ status: "measured", value: metrics({ duplicates: dups }) });
  assert.equal(full.duplicatesCapped, true);
  const none = r.refactorView({ status: "measured", value: metrics() });
  assert.equal(r.cappedText(none), null);
});

test("command: plain names are not quoted, paths with spaces and quotes are, and unknown parts are placeholders", () => {
  assert.equal(r.refactorCommand("sample-repo", "src/a.ts"), "npm run guard -- refactor sample-repo src/a.ts");
  assert.equal(r.refactorCommand("sample repo", "src/my file.ts"), 'npm run guard -- refactor "sample repo" "src/my file.ts"');
  assert.equal(r.refactorCommand("r", 'a"b.ts'), 'npm run guard -- refactor r "a\\"b.ts"');
  assert.equal(r.refactorCommand(null, null), "npm run guard -- refactor <repo> <path>");
});

test("first candidate: the first complex function, then the first long one, then the first duplicate place", () => {
  const v1 = r.refactorView({ status: "measured", value: metrics({ functions: [fn("x", "src/x.ts", 1, 90, 20)], functionCount: 1 }) });
  assert.equal(r.firstCandidatePath(v1), "src/x.ts");
  const v2 = r.refactorView({
    status: "measured",
    value: metrics({ duplicates: [{ hash: "h", lines: 12, places: [{ file: "src/d.ts", line: 1, endLine: 12 }] }] }),
  });
  assert.equal(r.firstCandidatePath(v2), "src/d.ts");
  assert.equal(r.firstCandidatePath(r.refactorView({ status: "measured", value: metrics() })), null);
});

test("refactor tab: read-only, no model or route call, no inline style, no link or apply control", () => {
  for (const name of ["refactor-page.tsx", "refactor-model.ts"]) {
    const src = readWeb("components", "app", "quality", name);
    assert.doesNotMatch(src, /apiPost|apiPut|apiDelete|fetch\(|confirmedStream|\/api\//, name);
    assert.doesNotMatch(src, /style=\{\{/, name);
    assert.doesNotMatch(src, /\bhref=\{|\bsrc=\{/, name);
    assert.doesNotMatch(src, /apply/i, name);
  }
});

test("wiring: the old code-review id still opens Code Quality on its Code Review tab, and is not in the sidebar", () => {
  const app = readWeb("App.tsx");
  const sidebar = /const SIDEBAR_NAV[^\n]*/.exec(app)?.[0] ?? "";
  assert.ok(sidebar.includes('"code-quality"'), "Code Quality stays in the sidebar");
  assert.ok(!sidebar.includes('"code-review"'), "Code Review has no sidebar entry of its own");
  assert.match(app, /\{ id: "code-review", label: "Code Review"/, "the id is still a valid view");
  assert.match(app, /view === "code-review" \? "code-review" : undefined/);
  assert.match(app, /reviewTarget=\{view === "code-review" \? codeReviewTarget : null\}/);
  assert.doesNotMatch(app, /import\("@\/views\/CodeReviewView"\)/, "Code Review is no longer lazy-loaded by App");
  const quality = readWeb("views", "CodeQualityView.tsx");
  assert.match(quality, /value: "code-review"|id: "code-review"/);
  assert.match(quality, /id: "refactor"/);
});
