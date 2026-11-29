import { test } from "node:test";
import assert from "node:assert/strict";
import { readCoverage } from "../src/quality/coverage.ts";

function lcov(...lines: string[]): string {
  return lines.join("\n") + "\n";
}

function cobertura(body: string, rootAttrs = ""): string {
  return `<?xml version="1.0" ?>\n<coverage ${rootAttrs} version="1">\n${body}\n</coverage>\n`;
}

test("LCOV: DA records give found, hit and a two-decimal percentage", () => {
  const text = lcov(
    "TN:",
    "SF:src/alpha.ts",
    "DA:1,3",
    "DA:2,0",
    "DA:3,1",
    "DA:4,0",
    "LF:4",
    "LH:2",
    "end_of_record",
  );
  const result = readCoverage([{ path: "lcov.info", text }]);
  assert.equal(result.status, "measured");
  assert.equal(result.linesFound, 4);
  assert.equal(result.linesHit, 2);
  assert.equal(result.pct, 50);
  assert.deepEqual(result.files, [{ file: "src/alpha.ts", found: 4, hit: 2, pct: 50 }]);
});

test("LCOV: DA lines win over LF and LH summary lines", () => {
  const text = lcov("SF:src/alpha.ts", "DA:1,1", "DA:2,1", "LF:10", "LH:1", "end_of_record");
  const result = readCoverage([{ path: "lcov.info", text }]);
  assert.equal(result.linesFound, 2);
  assert.equal(result.linesHit, 2);
  assert.equal(result.pct, 100);
});

test("LCOV: a file with only LF and LH uses the summary", () => {
  const text = lcov("SF:src/beta.ts", "LF:10", "LH:7", "end_of_record");
  const result = readCoverage([{ path: "lcov.info", text }]);
  assert.equal(result.status, "measured");
  assert.deepEqual(result.files, [{ file: "src/beta.ts", found: 10, hit: 7, pct: 70 }]);
  assert.equal(result.pct, 70);
});

test("LCOV: duplicate records for one file merge by line, taking the larger hit count", () => {
  const text = lcov(
    "SF:src/gamma.ts",
    "DA:1,1",
    "DA:2,0",
    "end_of_record",
    "SF:src/gamma.ts",
    "DA:2,5",
    "DA:3,0",
    "DA:1,0",
    "end_of_record",
  );
  const result = readCoverage([{ path: "lcov.info", text }]);
  assert.equal(result.status, "measured");
  assert.equal(result.files.length, 1);
  assert.deepEqual(result.files[0], { file: "src/gamma.ts", found: 3, hit: 2, pct: 66.67 });
});

test("LCOV: a malformed DA line makes the result partial with no total percentage", () => {
  const text = lcov("SF:src/delta.ts", "DA:1,1", "DA:2,zz", "DA:3,0", "end_of_record");
  const result = readCoverage([{ path: "lcov.info", text }]);
  assert.equal(result.status, "partial");
  assert.equal(result.pct, null);
  assert.equal(result.linesFound, 2);
  assert.ok(result.notes.some((n) => n.includes("not valid")));
});

test("LCOV: a negative or fractional count is rejected, not read as a number", () => {
  const text = lcov("SF:src/delta.ts", "DA:1,-1", "DA:2,1.5", "DA:3,1", "end_of_record");
  const result = readCoverage([{ path: "lcov.info", text }]);
  assert.equal(result.status, "partial");
  assert.equal(result.pct, null);
  assert.equal(result.linesFound, 1);
});

test("LCOV: a record that is never closed is partial, and its lines still count", () => {
  const text = lcov("SF:src/epsilon.ts", "DA:1,1", "DA:2,1");
  const result = readCoverage([{ path: "lcov.info", text }]);
  assert.equal(result.status, "partial");
  assert.equal(result.pct, null);
  assert.equal(result.linesFound, 2);
  assert.ok(result.notes.some((n) => n.includes("end_of_record")));
});

test("LCOV: a summary where hits exceed found is refused, not used", () => {
  const text = lcov("SF:src/zeta.ts", "LF:2", "LH:5", "end_of_record");
  const result = readCoverage([{ path: "lcov.info", text }]);
  assert.equal(result.status, "not_measured");
  assert.equal(result.pct, null);
  assert.deepEqual(result.files, []);
});

test("LCOV: absolute and parent-relative paths are reduced to a file name", () => {
  const text = lcov(
    "SF:C:\\Users\\sample\\repo\\src\\delta.ts",
    "DA:1,1",
    "end_of_record",
    "SF:/home/sample/work/src/omega.ts",
    "DA:1,0",
    "end_of_record",
    "SF:../shared/kappa.ts",
    "DA:1,1",
    "end_of_record",
  );
  const result = readCoverage([{ path: "lcov.info", text }]);
  const names = result.files.map((f) => f.file).sort();
  assert.deepEqual(names, ["delta.ts", "kappa.ts", "omega.ts"]);
  const json = JSON.stringify(result);
  assert.ok(!json.includes("Users"));
  assert.ok(!json.includes("sample"));
  assert.ok(!json.includes("C:"));
});

test("LCOV: the file name __proto__ is an ordinary key", () => {
  const text = lcov("SF:__proto__", "DA:1,1", "end_of_record");
  const result = readCoverage([{ path: "lcov.info", text }]);
  assert.equal(result.status, "measured");
  assert.deepEqual(result.files, [{ file: "__proto__", found: 1, hit: 1, pct: 100 }]);
  assert.equal(({} as Record<string, unknown>)["found"], undefined);
});

test("Cobertura: per-line hits, merged across classes that share a file", () => {
  const body = [
    "<sources><source>src</source></sources>",
    "<packages><package name=\"p\"><classes>",
    "<class name=\"Epsilon\" filename=\"src/epsilon.py\"><lines>",
    "<line number=\"1\" hits=\"1\"/><line number=\"2\" hits=\"0\"/>",
    "</lines></class>",
    "<class name=\"Epsilon2\" filename=\"src/epsilon.py\"><lines>",
    "<line number=\"2\" hits=\"3\"/><line number=\"3\" hits=\"0\"/>",
    "</lines></class>",
    "</classes></package></packages>",
  ].join("\n");
  const result = readCoverage([{ path: "coverage.xml", text: cobertura(body, "line-rate=\"0.5\"") }]);
  assert.equal(result.status, "measured");
  assert.deepEqual(result.files, [{ file: "src/epsilon.py", found: 3, hit: 2, pct: 66.67 }]);
  assert.equal(result.pct, 66.67);
});

test("Cobertura: comments and CDATA are ignored, and entities in names are decoded", () => {
  const body = [
    "<!-- generated by a sample tool -->",
    "<packages><classes>",
    "<class filename=\"src/a&amp;b.ts\"><lines>",
    "<line number=\"1\" hits=\"1\"/>",
    "</lines></class>",
    "</classes></packages>",
  ].join("\n");
  const result = readCoverage([{ path: "coverage.xml", text: cobertura(body) }]);
  assert.equal(result.status, "measured");
  assert.equal(result.files[0]?.file, "src/a&b.ts");
});

test("Cobertura: a DOCTYPE or entity declaration is refused", () => {
  const text = '<?xml version="1.0"?>\n<!DOCTYPE coverage [ <!ENTITY sample "x"> ]>\n'
    + "<coverage lines-valid=\"4\" lines-covered=\"4\"></coverage>";
  const result = readCoverage([{ path: "coverage.xml", text }]);
  assert.equal(result.status, "not_measured");
  assert.equal(result.pct, null);
  assert.ok(result.notes.some((n) => n.includes("DTD or entity")));
});

test("Cobertura: report-wide totals are used when there are no per-line records", () => {
  const text = cobertura("", "lines-valid=\"8\" lines-covered=\"6\"");
  const result = readCoverage([{ path: "coverage.xml", text }]);
  assert.equal(result.status, "measured");
  assert.deepEqual(result.files, [{ file: "(report total)", found: 8, hit: 6, pct: 75 }]);
  assert.equal(result.pct, 75);
});

test("Cobertura: a malformed line attribute makes the result partial", () => {
  const body = "<class filename=\"src/eta.ts\"><lines>"
    + "<line number=\"x\" hits=\"1\"/><line number=\"2\" hits=\"1\"/>"
    + "</lines></class>";
  const result = readCoverage([{ path: "coverage.xml", text: cobertura(body) }]);
  assert.equal(result.status, "partial");
  assert.equal(result.pct, null);
  assert.equal(result.linesFound, 1);
});

test("Cobertura: a truncated tag is not read at all", () => {
  const text = "<coverage lines-valid=\"2\" lines-covered=\"1\"";
  const result = readCoverage([{ path: "coverage.xml", text }]);
  assert.equal(result.status, "not_measured");
  assert.equal(result.pct, null);
  assert.equal(result.linesFound, 0);
});

test("a file that is neither LCOV nor Cobertura is not measured", () => {
  const result = readCoverage([{ path: "notes.txt", text: "hello there\nnothing to see" }]);
  assert.equal(result.status, "not_measured");
  assert.equal(result.pct, null);
  assert.deepEqual(result.files, []);
  assert.ok(result.notes.some((n) => n.includes("not LCOV or Cobertura")));
});

test("no coverage file: not_measured with a null percentage", () => {
  const result = readCoverage([]);
  assert.equal(result.status, "not_measured");
  assert.equal(result.pct, null);
  assert.equal(result.linesFound, 0);
  assert.deepEqual(result.files, []);
});

test("a valid report with no instrumented lines is not 0% or 100%", () => {
  const result = readCoverage([{ path: "lcov.info", text: lcov("SF:src/theta.ts", "end_of_record") }]);
  assert.equal(result.status, "not_measured");
  assert.equal(result.pct, null);
  assert.ok(result.notes.some((n) => n.includes("No instrumented lines")));
});

test("files are listed worst first, with exact counts", () => {
  const text = lcov(
    "SF:src/full.ts", "DA:1,1", "DA:2,1", "end_of_record",
    "SF:src/quarter.ts", "DA:1,1", "DA:2,0", "DA:3,0", "DA:4,0", "end_of_record",
    "SF:src/half.ts", "DA:1,1", "DA:2,0", "end_of_record",
  );
  const result = readCoverage([{ path: "lcov.info", text }]);
  assert.deepEqual(
    result.files.map((f) => [f.file, f.pct]),
    [["src/quarter.ts", 25], ["src/half.ts", 50], ["src/full.ts", 100]],
  );
  assert.equal(result.linesFound, 8);
  assert.equal(result.linesHit, 4);
  assert.equal(result.pct, 50);
});

test("reports from LCOV and Cobertura merge into one total", () => {
  const first = lcov("SF:src/shared.ts", "DA:1,1", "DA:2,0", "end_of_record");
  const second = cobertura("<class filename=\"src/shared.ts\"><lines>"
    + "<line number=\"2\" hits=\"4\"/><line number=\"3\" hits=\"1\"/>"
    + "</lines></class>");
  const result = readCoverage([
    { path: "lcov.info", text: first },
    { path: "coverage.xml", text: second },
  ]);
  assert.equal(result.status, "measured");
  assert.deepEqual(result.files, [{ file: "src/shared.ts", found: 3, hit: 3, pct: 100 }]);
});

test("a percentage that is really 0% is reported as 0, from measured lines", () => {
  const result = readCoverage([{ path: "lcov.info", text: lcov("SF:src/iota.ts", "DA:1,0", "DA:2,0", "end_of_record") }]);
  assert.equal(result.status, "measured");
  assert.equal(result.pct, 0);
});

test("a long list of files is capped, and the totals still count every file", () => {
  const parts: string[] = [];
  for (let i = 0; i < 205; i++) parts.push(`SF:src/file-${i}.ts`, "DA:1,1", "end_of_record");
  const result = readCoverage([{ path: "lcov.info", text: lcov(...parts) }]);
  assert.equal(result.files.length, 200);
  assert.equal(result.linesFound, 205);
  assert.equal(result.linesHit, 205);
  assert.equal(result.pct, 100);
  assert.ok(result.notes.some((n) => n.includes("5 more files")));
});

test("a long relative path is cut to its last characters, so the file name survives", () => {
  const long = "a/".repeat(200) + "tail-name.ts";
  const result = readCoverage([{ path: "lcov.info", text: lcov(`SF:${long}`, "DA:1,1", "end_of_record") }]);
  const file = result.files[0]?.file ?? "";
  assert.ok(file.endsWith("tail-name.ts"));
  assert.ok(file.length <= 256);
});

test("an empty or non-text report is refused without throwing", () => {
  const result = readCoverage([{ path: "lcov.info", text: "" }]);
  assert.equal(result.status, "not_measured");
  assert.equal(result.pct, null);
});
