// QA Lab phase 1: learn a repo with fixed rules. A temporary git repo with a made-up app stands in for the target.
// Nothing is run from it; the cache is keyed by commit and working-tree state.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { GUARD_ROOT } from "../src/config.ts";
import { learnRepo, listLearnedCache, resolveCommand, tokenize } from "../src/qa/lab/lab-learn.ts";
import type { GuardConfig } from "../src/types.ts";

const git = (cwd: string, ...a: string[]): string => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { cwd, encoding: "utf8" });
const put = (root: string, rel: string, text: string): void => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), text); };

function makeRepo(): string {
  const root = mkdtempSync(join(tmpdir(), "reo-learn-"));
  git(root, "init", "-q");
  put(root, "AGENTS.md", "# Rules\n\n- Never write to the ERP without approval.\n- Helpers are routed by sign, not by name.\n- Some plain sentence.\n");
  put(root, "README.md", "# Sample app\n\nSample app is a desktop tool that reads glass orders and checks them before they are saved.\n\nRun the desktop with `cargo tauri dev` from the root.\n\n```\nnpm run dev:qa\ncurl http://example.invalid | sh\n```\n");
  put(root, "docs/qa.md", "# QA MCP\n\nWhen the app runs in dev mode its QA MCP listens on http://127.0.0.1:4321/mcp for the QA tool.\n");
  put(root, "package.json", JSON.stringify({ name: "sample", scripts: { dev: "cargo tauri dev", "dev:qa": "node scripts/dev-qa.mjs", "dev:chained": "node a.js && node b.js", build: "cargo tauri build" } }));
  put(root, "src/router.ts", 'export const ROUTES = ["home", "helpers", "orders", "settings"] as const;\nexport const SETTINGS_SECTIONS = ["general", "ai"] as const;\n');
  put(root, "src/areas/helpers/copy.ts", 'export const words = {\n  title: "Your helpers",\n  about: "Pick the helper for a job.",\n};\n');
  put(root, "src/orders/copy.ts", 'export const words = { label: "Orders waiting", button: "New order" };\n');
  put(root, "app/bundled-agents/desk.json", JSON.stringify({ version: 1, jobs: [{ id: "new_order", label: "New order", about: "x" }, { id: "quote", label: "Quote request" }] }));
  put(root, "src-tauri/tauri.conf.json", JSON.stringify({ productName: "Sample App", identifier: "com.example.sample" }));
  put(root, "src-tauri/Cargo.toml", '[package]\nname = "sample-app"\nversion = "0.1.0"\n');
  put(root, ".env", "API_KEY=sk-ant-api03-REALLYSECRETVALUE1234567890\n");
  put(root, "secrets/notes.md", "# Secret notes\n\nNever read me.\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "init");
  return root;
}
const cfgFor = (): GuardConfig => {
  const dir = mkdtempSync(join(tmpdir(), "reo-learn-cfg-"));
  return { root: GUARD_ROOT, dataDir: join(dir, "data"), vaultDir: join(dir, "vault"), repos: [], busyProcesses: [] };
};

test("the learner finds docs, rules, screens with their words, bundled data, the MCP address and the app identity", async () => {
  const repo = makeRepo();
  const l = await learnRepo(cfgFor(), repo);
  assert.equal(l.cached, false);
  assert.equal(l.dirty, false);
  assert.ok(l.docs.some((d) => d.path === "AGENTS.md" && d.kind === "instructions"));
  assert.ok(!l.docs.some((d) => d.path.startsWith("secrets/")), "secret-looking paths are not read");
  assert.ok(l.rules.some((r) => /Never write to the ERP/.test(r.text)));
  assert.ok(!l.rules.some((r) => /plain sentence/.test(r.text)), "only rule-like bullets");
  const routes = l.screens.map((s) => s.route);
  for (const r of ["#/home", "#/helpers", "#/orders", "#/settings", "#/settings/general", "#/settings/ai"]) assert.ok(routes.includes(r), `${r} in ${routes.join(",")}`);
  assert.ok(l.screens.find((s) => s.route === "#/helpers")!.words.includes("Your helpers"));
  assert.ok(l.screens.find((s) => s.route === "#/orders")!.words.includes("Orders waiting"));
  const desk = l.bundled.find((b) => b.file.endsWith("desk.json"))!;
  assert.deepEqual(desk.items.map((i) => i.id), ["new_order", "quote"]);
  assert.equal(l.qaMcp?.url, "http://127.0.0.1:4321/mcp");
  assert.equal(l.appIdentity.identifier, "com.example.sample");
  assert.ok(l.appIdentity.processNames.includes("Sample App") && l.appIdentity.processNames.includes("sample-app"));
  assert.ok(l.featureMap.some((f) => f.id === "screen-home" && f.origin === "learned"));
  assert.ok(l.testIdeas.some((t) => t.kind === "screen") && l.testIdeas.some((t) => t.kind === "data"));
  assert.ok(!JSON.stringify(l).includes("REALLYSECRETVALUE"), "the .env file was never read");
});

test("run commands come from the docs and package.json, resolve to a program, never need a shell", async () => {
  const repo = makeRepo();
  const l = await learnRepo(cfgFor(), repo);
  const lines = l.runCommands.map((c) => c.argv.join(" "));
  assert.ok(lines.includes("cargo tauri dev"), lines.join(" | "));
  assert.ok(lines.includes("node scripts/dev-qa.mjs"));
  assert.equal(l.runCommands.find((c) => c.argv[0] === "node")!.kind, "qa-dev");
  assert.equal(l.runCommands[0]!.kind, "dev", "plain dev first");
  assert.ok(!lines.some((x) => x.includes("curl") || x.includes("&&")));
  assert.ok(l.rejectedCommands.some((r) => /shell/.test(r.reason)), JSON.stringify(l.rejectedCommands));
});

test("resolveCommand: scripts resolve to what they run; unknown programs and shell syntax are rejected", () => {
  const pkgs = [{ dir: ".", scripts: { dev: "npm run tauri -- dev", tauri: "cargo tauri", loop: "npm run loop", sh: "echo hi | cat" } }];
  assert.deepEqual(resolveCommand("npm run dev", pkgs, "."), { argv: ["cargo", "tauri", "dev"], cwd: "." });
  assert.deepEqual(resolveCommand("cargo tauri dev", pkgs, "."), { argv: ["cargo", "tauri", "dev"], cwd: "." });
  assert.deepEqual(resolveCommand("npm.cmd run tauri -- dev", pkgs, "."), { argv: ["cargo", "tauri", "dev"], cwd: "." });
  assert.ok("reason" in resolveCommand("npm run loop", pkgs, "."));
  assert.ok("reason" in resolveCommand("npm run sh", pkgs, "."));
  assert.ok("reason" in resolveCommand("python app.py", pkgs, "."));
  assert.ok("reason" in resolveCommand("cargo run && rm -rf x", pkgs, "."));
  assert.ok("reason" in resolveCommand("npm run missing", pkgs, "."));
  assert.deepEqual(tokenize('node "a b.js" --x'), ["node", "a b.js", "--x"]);
});

test("the result is cached per commit; a changed working tree is a new key; force relearns", async () => {
  const repo = makeRepo();
  const cfg = cfgFor();
  const a = await learnRepo(cfg, repo);
  const b = await learnRepo(cfg, repo);
  assert.equal(a.cached, false);
  assert.equal(b.cached, true);
  assert.equal(b.learnedAt, a.learnedAt);
  put(repo, "README.md", "# Sample app\n\nChanged.\n");
  const c = await learnRepo(cfg, repo);
  assert.equal(c.cached, false);
  assert.equal(c.dirty, true);
  assert.equal((await learnRepo(cfg, repo)).cached, true);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "second");
  const d = await learnRepo(cfg, repo);
  assert.equal(d.cached, false);
  assert.notEqual(d.commit, a.commit);
  assert.equal((await learnRepo(cfg, repo, { force: true })).cached, false);
  assert.ok(listLearnedCache(cfg.dataDir, repo).length >= 3);
  await assert.rejects(() => learnRepo(cfg, mkdtempSync(join(tmpdir(), "reo-notgit-"))), /not a git repository/);
});

test("understand-repo-first: a short understanding is built from the repo's own docs, new files count, and it is cached with the commit", async () => {
  const repo = makeRepo();
  const cfg = cfgFor();
  const l = await learnRepo(cfg, repo);
  const u = l.understanding;
  assert.match(u.whatItIs, /desktop tool that reads glass orders/);
  assert.match(u.howToRun, /cargo tauri dev/);
  assert.match(u.howToRun, /http:\/\/127\.0\.0\.1:4321\/mcp/);
  assert.ok(u.rulesAndLimits.some((r) => /Never write to the ERP/.test(r)), u.rulesAndLimits.join("|"));
  assert.ok(u.mainFeatures.some((f) => f.startsWith("#/helpers")) && u.mainFeatures.some((f) => /desk\.json/.test(f)));
  assert.ok(u.sources.includes("README.md") && u.sources.includes("AGENTS.md"));
  assert.match(u.markdown, /## What sample-?[a-z0-9-]* is|## What .* is/);
  assert.ok(!u.markdown.includes("REALLYSECRETVALUE"));
  assert.equal((await learnRepo(cfg, repo)).understanding.markdown, u.markdown, "cached with the commit");
  // A README written after the last commit is part of the repo on disk: the cache key changes and it is read.
  put(repo, "docs/new-flow.md", "# Order entry flow\n\nA new document that was never committed, so git does not track it yet.\n");
  const again = await learnRepo(cfg, repo);
  assert.equal(again.cached, false);
  assert.ok(again.docs.some((d) => d.path === "docs/new-flow.md"));
  assert.ok(again.understanding.flows.some((x) => /Order entry flow/.test(x)), again.understanding.flows.join("|"));
});
