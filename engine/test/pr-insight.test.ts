// Conflict, review and check state mapping, secret redaction and offline PR findings. No network or model.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { checksState, conflictFromAzure, conflictFromGithub, redact, reviewFromAzure, reviewFromGithub } from "../src/prs/model.ts";
import { analyzeChanges, categoriesOf } from "../src/prs/issues.ts";
import type { ChangeFile } from "../src/prs/issues.ts";
import { loadRules } from "../src/review/tier0.ts";
import { fakeSecret } from "./chat-helpers.ts";

const rules = loadRules(join(import.meta.dirname, "..", ".."));

test("Azure merge status maps to a conflict state; anything unclear is never clean", () => {
  const of = (v: unknown) => conflictFromAzure(v, "open").state;
  assert.equal(of("conflicts"), "conflicts");
  assert.equal(of("succeeded"), "clean");
  assert.equal(of("queued"), "computing");
  assert.equal(of("notSet"), "computing");
  for (const v of ["rejectedByPolicy", "failure", "somethingNew", "toString", "", undefined, null, 4]) assert.equal(of(v), "unknown", String(v));
  // A closed or merged pull request keeps an old status.
  assert.equal(conflictFromAzure("succeeded", "merged").state, "unknown");
});

test("GitHub mergeable maps to a conflict state; null is not yet computed, missing is unknown", () => {
  assert.equal(conflictFromGithub(true, "clean", "open").state, "clean");
  assert.equal(conflictFromGithub(true, "blocked", "open").state, "clean");
  assert.equal(conflictFromGithub(false, "dirty", "open").state, "conflicts");
  assert.equal(conflictFromGithub(null, "unknown", "open").state, "computing");
  assert.equal(conflictFromGithub(undefined, undefined, "open").state, "unknown");
  // The two fields disagree: do not claim either.
  assert.equal(conflictFromGithub(true, "dirty", "open").state, "unknown");
  assert.equal(conflictFromGithub(true, "clean", "closed").state, "unknown");
});

test("review state from Azure votes and GitHub reviews", () => {
  assert.equal(reviewFromAzure([{ vote: 10 }, { vote: 0 }]), "approved");
  assert.equal(reviewFromAzure([{ vote: 10 }, { vote: 0, isRequired: true }]), "waiting");
  assert.equal(reviewFromAzure([{ vote: 10 }, { vote: -5 }]), "changes-requested");
  assert.equal(reviewFromAzure([{ vote: -10 }]), "changes-requested");
  assert.equal(reviewFromAzure([]), "waiting");
  assert.equal(reviewFromAzure(undefined), "unknown");
  const r = (user: string, state: string) => ({ user: { login: user }, state });
  assert.equal(reviewFromGithub([r("a", "CHANGES_REQUESTED"), r("a", "APPROVED")]), "approved");
  assert.equal(reviewFromGithub([r("a", "APPROVED"), r("b", "CHANGES_REQUESTED")]), "changes-requested");
  assert.equal(reviewFromGithub([r("a", "CHANGES_REQUESTED"), r("a", "COMMENTED")]), "changes-requested");
  assert.equal(reviewFromGithub([r("a", "APPROVED"), r("a", "DISMISSED")]), "waiting");
  assert.equal(reviewFromGithub(undefined), "unknown");
});

test("checks are passing only when every source was read completely", () => {
  assert.equal(checksState(["passed", "skipped"], true), "passing");
  assert.equal(checksState(["passed"], false), "unknown");
  assert.equal(checksState(["passed", "failed"], false), "failing");
  assert.equal(checksState(["passed", "pending"], true), "pending");
  assert.equal(checksState(["passed", "unknown"], true), "unknown");
  assert.equal(checksState([], true), "none");
  assert.equal(checksState([], false), "unknown");
});

test("redact hides secret values and keeps the rest", () => {
  const secret = fakeSecret();
  const out = redact(`before ${secret} after`);
  assert.ok(!out.includes(secret));
  assert.match(out, /^before \[hidden: GITHUB_TOKEN\] after$/);
  assert.equal(redact("plain text"), "plain text");
});

const patch = (path: string, added: string[]): string =>
  `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1,1 +1,${added.length + 1} @@\n keep\n${added.map((l) => "+" + l).join("\n")}\n`;
const file = (path: string, added: string[] = ["const a = 1;"], over: Partial<ChangeFile> = {}): ChangeFile =>
  ({ path, oldPath: path, status: "modified", additions: added.length, deletions: 0, patch: patch(path, added), noTextReason: null, ...over });
const run = (files: ChangeFile[], listTruncated = false) => analyzeChanges({ files, listTruncated, rules });

test("rule and secret findings carry file, line and reason and never the value", () => {
  const secret = fakeSecret();
  const r = run([file("src/app.ts", ["ok()", `const token = "${secret}";`, "try { x() } catch {}"]), file("src/app.test.ts")]);
  const found = r.findings.find((f) => f.rule === "secret-in-code")!;
  assert.deepEqual([found.file, found.line, found.severity], ["src/app.ts", 3, "blocker"]);
  assert.match(found.why, /value is not shown/i);
  assert.equal(r.findings.find((f) => f.rule === "swallowed-catch-block")!.line, 4);
  assert.ok(!JSON.stringify(r).includes(secret));
  assert.equal(r.status, "complete");
});

test("a secret in a secret-like file is still found and still not shown", () => {
  const secret = fakeSecret();
  const r = run([file(".env", [`API_TOKEN=${secret}`])]);
  assert.ok(r.findings.some((f) => f.file === ".env" && f.rule.includes("secret")));
  assert.ok(!JSON.stringify(r).includes(secret));
});

test("only added lines are checked", () => {
  const p = "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1,2 +1,1 @@\n-try {} catch {}\n keep\n";
  const r = run([{ path: "a.ts", oldPath: "a.ts", status: "modified", additions: 0, deletions: 1, patch: p, noTextReason: null }]);
  assert.equal(r.findings.filter((f) => f.kind === "rule").length, 0);
});

test("skipped, binary, cut and missing text make the result partial, with the reason", () => {
  const noText = run([file("big.ts", [], { patch: null, noTextReason: "too large to compare here", additions: null, deletions: null })]);
  assert.equal(noText.status, "partial");
  assert.match(noText.partialReasons.join(" "), /too large/);
  assert.equal(noText.files[0]!.checked, false);
  const lock = run([file("package-lock.json")]);
  assert.equal(lock.status, "partial");
  assert.match(lock.partialReasons.join(" "), /lockfile/);
  const bin = run([file("a.ts", [], { patch: "diff --git a/a.ts b/a.ts\nBinary files a/a.ts and b/a.ts differ\n" })]);
  assert.equal(bin.status, "partial");
  assert.equal(run([file("a.test.ts")], true).status, "partial");
  assert.equal(run([file("a.test.ts", ["one"], { additions: 50 })]).status, "partial");
  // A deleted file has no added lines, so nothing is left unchecked.
  assert.equal(run([file("old.test.ts", [], { status: "deleted", patch: null, noTextReason: "left out" })]).status, "complete");
});

test("signals: size, missing tests, risky areas and deleted tests", () => {
  const signals = (files: ChangeFile[]) => run(files).findings.filter((f) => f.kind === "signal").map((f) => `${f.rule}:${f.file ?? ""}`);
  assert.deepEqual(signals([file("src/app.ts")]), ["no-tests-changed:"]);
  assert.deepEqual(signals([file("src/app.ts"), file("src/app.test.ts")]), []);
  assert.ok(signals(Array.from({ length: 31 }, (_, i) => file(`docs/d${i}.md`))).includes("very-large:"));
  assert.ok(signals([file("docs/a.md", ["x"], { additions: 900 })]).includes("very-large:"));
  const s = signals([
    file("package.json"), file("db/migrations/001_add.sql"), file("src/auth/login.ts"), file(".github/workflows/ci.yml"),
    file("config/app.yaml"), file("tests/old.test.ts", [], { status: "deleted", patch: null }),
  ]);
  for (const want of ["dependency-change:package.json", "migration-change:db/migrations/001_add.sql", "security-area:src/auth/login.ts", "ci-change:.github/workflows/ci.yml", "config-change:config/app.yaml", "test-deleted:tests/old.test.ts"]) {
    assert.ok(s.includes(want), want);
  }
  assert.ok(!categoriesOf("src/authors/list.ts").includes("security"));
});

test("files are ranked by risk and the checks that ran are listed", () => {
  const r = run([file("docs/readme.md"), file("src/auth/session.ts", ["try { x() } catch {}"]), file("src/plain.test.ts")]);
  assert.equal([...r.files].sort((a, b) => b.risk - a.risk)[0]!.path, "src/auth/session.ts");
  assert.ok(r.checks.length >= 3);
  assert.ok(r.notRun.length >= 1);
});
