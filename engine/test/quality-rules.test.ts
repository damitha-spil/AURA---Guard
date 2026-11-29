// Built-in structural rules (tier-0 suite): the two shell and HTML rules must catch real cases and must
// not fire on database or regex .exec, on text inside strings and comments, or on the scanner's own text.
import { test } from "node:test";
import assert from "node:assert/strict";
import { builtinAstRuleHits, BUILTIN_AST_RULES } from "../src/qe/tier0_suite.ts";

const shell = (rel: string, line: string): string[] => builtinAstRuleHits(rel, line).filter((h) => h.ruleId === "no-shell-exec-string").map((h) => h.severity);
const html = (rel: string, line: string): string[] => builtinAstRuleHits(rel, line).filter((h) => h.ruleId === "no-dangerously-set-html").map((h) => h.severity);

test("rules keep their severities", () => {
  const shellRule = BUILTIN_AST_RULES.find((r) => r.id === "no-shell-exec-string");
  const htmlRule = BUILTIN_AST_RULES.find((r) => r.id === "no-dangerously-set-html");
  assert.equal(shellRule?.severity, "critical");
  assert.equal(htmlRule?.severity, "high");
});

test("shell rule: a database .exec with a template is NOT flagged", () => {
  assert.deepEqual(shell("engine/src/db.ts", "db.exec(`DROP TABLE IF EXISTS ${t}`);"), []);
  assert.deepEqual(shell("engine/src/db.ts", "  this.db.exec(`CREATE INDEX ${name} ON ${table}`);"), []);
});

test("shell rule: a regex .exec with a template is NOT flagged", () => {
  assert.deepEqual(shell("engine/src/x.ts", "const m = /item/.exec(`item ${n}`);"), []);
  assert.deepEqual(shell("engine/src/x.ts", "const m = pattern.exec(`value ${v}`);"), []);
});

test("shell rule: bare exec/execSync from child_process with interpolation IS flagged", () => {
  assert.deepEqual(shell("engine/src/run.ts", "exec(`ls ${dir}`, cb);"), ["critical"]);
  assert.deepEqual(shell("engine/src/run.ts", "const out = execSync(`git log ${sha}`);"), ["critical"]);
});

test("shell rule: child_process.exec and cp.exec member calls with interpolation ARE flagged", () => {
  assert.deepEqual(shell("engine/src/run.ts", "child_process.execSync(`rm -rf ${path}`);"), ["critical"]);
  assert.deepEqual(shell("engine/src/run.ts", "cp.exec(`git ${arg}`, cb);"), ["critical"]);
});

test("shell rule: shell: true in real code IS flagged", () => {
  assert.deepEqual(shell("engine/src/run.ts", "spawn(\"ls\", [], { shell: true });"), ["critical"]);
});

test("shell rule: text inside string literals and comments is NOT flagged", () => {
  assert.deepEqual(shell("engine/src/msg.ts", 'const msg = "exec(`${x}`) is unsafe";'), []);
  assert.deepEqual(shell("engine/src/msg.ts", "// exec(`${x}`) would be unsafe here"), []);
  assert.deepEqual(shell("engine/src/msg.ts", 'const hint = "use shell: true only in tests";'), []);
});

test("shell rule: the scanner's own message text is NOT flagged", () => {
  assert.deepEqual(shell("engine/src/qe/tier0_suite.ts", '    message: "Shell execution with interpolation or shell:true; use execFile/spawn with an argument array.",'), []);
});

test("html rule: the JSX attribute IS flagged", () => {
  assert.deepEqual(html("web/src/a.tsx", "<div dangerouslySetInnerHTML={{ __html: body }} />"), ["high"]);
});

test("html rule: the object-property form IS flagged", () => {
  assert.deepEqual(html("web/src/a.ts", "const props = { dangerouslySetInnerHTML: { __html: body } };"), ["high"]);
});

test("html rule: the scanner's own message and rule text are NOT flagged", () => {
  assert.deepEqual(html("engine/src/qe/tier0_suite.ts", '    message: "dangerouslySetInnerHTML bypasses React XSS escaping; sanitize or render structured nodes.",'), []);
  assert.deepEqual(html("engine/src/qe/tier0_suite.ts", "    re: /\\bdangerouslySetInnerHTML\\b/,"), []);
  assert.deepEqual(html("web/src/a.tsx", "// do not use dangerouslySetInnerHTML here"), []);
});
