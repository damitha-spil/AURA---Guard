import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { explainText, findLocations } from "../src/qa/defect-insight.ts";

const f = (actual: string, extra: Record<string, unknown> = {}) => ({ title: "x", target: "Copy", actual, phase: "explore" as const, route: "home", ...extra });

test("known failures are explained and rated, without calling every one a real bug", () => {
  const clip = explainText(f("New error after the action: promise: NotAllowedError: Failed to execute 'writeText' on 'Clipboard': Document is not focused."));
  assert.equal(clip.assessment, "likely-test-artifact");
  assert.equal(explainText(f("owasp.sql-injection.string-interpolation at src/areas/tools/copy.ts:29")).assessment, "likely-test-artifact");
  assert.equal(explainText(f("owasp.sql-injection.string-interpolation at src/db/orders.ts:5")).assessment, "needs-checking");
  assert.match(explainText(f("1 finding(s). First: CVE-2022-3517 (high)")).summary, /CVE-2022-3517/);
  assert.equal(explainText(f("New error after the action: TypeError: x is undefined")).assessment, "likely-real");
  assert.equal(explainText(f("something new")).assessment, "needs-checking");
});

test("code locations: named lines, import loops and labels; never outside the repo or in secret files", () => {
  const repo = mkdtempSync(join(tmpdir(), "insight-"));
  try {
    mkdirSync(join(repo, "src"), { recursive: true });
    mkdirSync(join(repo, "node_modules", "x"), { recursive: true });
    writeFileSync(join(repo, "src", "a.ts"), 'import { b } from "./b";\nexport const a = 1;\n');
    writeFileSync(join(repo, "src", "b.ts"), '// b\nimport { a } from "./a";\n');
    writeFileSync(join(repo, "src", "Button.tsx"), 'export const l = "Copy";\n');
    writeFileSync(join(repo, "node_modules", "x", "y.ts"), '"Copy"\n');
    writeFileSync(join(repo, ".env"), "A=1\n");
    assert.deepEqual(findLocations(repo, f("rule at src/b.ts:2")).map((l) => `${l.file}:${l.line}`), ["src/b.ts:2"]);
    assert.deepEqual(findLocations(repo, f("cycle: src/a.ts > src/b.ts > src/a.ts", { phase: "security" })).map((l) => `${l.file}:${l.line}`), ["src/a.ts:1", "src/b.ts:2"]);
    assert.deepEqual(findLocations(repo, f("failed")).map((l) => l.file), ["src/Button.tsx"]);
    assert.deepEqual(findLocations(repo, f("at ../outside.ts:1", { phase: "security" })), []);
    assert.deepEqual(findLocations(repo, f("at .env:1", { phase: "security" })), []);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
