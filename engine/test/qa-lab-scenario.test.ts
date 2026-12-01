// QA Lab scenarios: the library, generated orders with known answers, reading the app's chat record read-only,
// scoring tool calls, ground-truth checks, the eval diff, and one scored wording against a fake app and a
// real temporary chat database. No app, model or shape service is used.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { deflateRawSync } from "node:zlib";
import { GUARD_ROOT } from "../src/config.ts";
import { openBridge } from "../src/qa/full-qa-bridge.ts";
import type { SnapEl } from "../src/qa/full-qa-types.ts";
import { loadForbidden } from "../src/qa/safety.ts";
import { chatBaseline, readChatRecord, scoreToolCalls } from "../src/qa/lab/chat-record.ts";
import { writeFixtures } from "../src/qa/lab/lab-fixtures.ts";
import { loadLabFlows } from "../src/qa/lab/lab-flows.ts";
import { generateOrder } from "../src/qa/lab/scenario-generate.ts";
import { findScenariosDir, forSet, loadScenarios, validateScenario } from "../src/qa/lab/scenario-library.ts";
import { sampleScenario, writeSampleScenarios } from "./lab-sample-scenarios.ts";
import { answerDone, runScenarios, runWording, summarizeEvals } from "../src/qa/lab/scenario-run.ts";
import { TRUTH_TOOLS, checkFacts, checkNoInvented, matchForbiddenName, openShapeTruth, checkTruth } from "../src/qa/lab/scenario-truth.ts";
import type { Scenario, WordingResult } from "../src/qa/lab/scenario-types.ts";
import type { Snap } from "../src/qa/full-qa-types.ts";

function chatDb(): { file: string; db: DatabaseSync } {
  const file = join(mkdtempSync(join(tmpdir(), "reo-chatdb-")), "memory.db");
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY);
    CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL, tool_calls TEXT, tool_call_id TEXT, created_at INTEGER NOT NULL, content_blob TEXT);
    CREATE TABLE blobs (id TEXT PRIMARY KEY, size INTEGER NOT NULL, codec TEXT NOT NULL, data BLOB NOT NULL, created_at INTEGER NOT NULL);
    INSERT INTO sessions VALUES ('s1');`);
  return { file, db };
}
const addMsg = (db: DatabaseSync, role: string, content: string, calls?: unknown, callId?: string, blob?: string): void => {
  db.prepare("INSERT INTO messages (session_id, role, content, tool_calls, tool_call_id, created_at, content_blob) VALUES ('s1', ?, ?, ?, ?, 1, ?)").run(role, content, calls ? JSON.stringify(calls) : null, callId ?? null, blob ?? null);
};
const call = (id: string, name: string, args: unknown): unknown => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });

const sample = (): Scenario => sampleScenario();

test("scenarios live in the target repo: found by the <NAME>-scenarios convention or a named folder, never from REO", () => {
  const repo = mkdtempSync(join(tmpdir(), "reo-scn-repo-"));
  assert.equal(findScenariosDir(repo), null, "a repo without the folder has none");
  assert.deepEqual(loadScenarios(null).scenarios, []);
  const dir = writeSampleScenarios(repo, "DEMO-scenarios");
  assert.equal(findScenariosDir(repo), dir);
  writeFileSync(join(dir, "broken.json"), "{ not json");
  writeFileSync(join(dir, "bad.json"), JSON.stringify({ id: "Bad Id" }));
  writeFileSync(join(dir, "flows.json"), JSON.stringify({ flows: [] }));
  const l = loadScenarios(dir);
  assert.deepEqual(l.scenarios.map((x) => x.id).sort(), ["order-generated-traps", "order-pdf-sample"]);
  assert.deepEqual(l.problems.map((p) => p.file).sort(), ["bad.json", "broken.json"], "flows.json is not a scenario file");
  for (const x of l.scenarios) {
    assert.equal(x.readOnly, true);
    assert.ok(x.expect.tools.forbidden.includes("create*") && x.expect.tools.forbidden.includes("approve*"), x.id);
  }
  assert.equal(forSet(l.scenarios, "quick").length, 1);
  assert.equal(forSet(l.scenarios, "full").length, 2);
  assert.match(validateScenario({ ...sample(), set: "some" })!, /set/);
  // A named folder must be inside the repo; with several folders the repo's own name wins.
  mkdirSync(join(repo, "other-scenarios"));
  assert.equal(findScenariosDir(repo, "other-scenarios"), join(repo, "other-scenarios"));
  assert.equal(findScenariosDir(repo, "../elsewhere"), null);
  const named = join(repo, "x", "my-app");
  mkdirSync(join(named, "my-app-scenarios"), { recursive: true });
  mkdirSync(join(named, "aaa-scenarios"), { recursive: true });
  assert.equal(findScenariosDir(named), join(named, "my-app-scenarios"));
  // A scenario's own flows.json adds flows; it cannot remove REO's.
  writeFileSync(join(dir, "flows.json"), JSON.stringify({ approvalNames: ["release order"], flows: [{ id: "app-flow", title: "App flow", requires: [], fixtures: [], steps: [{ do: "navigate", route: "#/home" }] }] }));
  const flows = loadLabFlows(GUARD_ROOT, dir);
  assert.ok(flows.flows.some((x) => x.id === "app-flow") && flows.flows.some((x) => x.id === "chat-round-trip"));
  assert.ok(flows.approvalNames.includes("release order") && flows.approvalNames.includes("approve"));
});

test("generated orders are deterministic, have known answers and the traps are in the facts", () => {
  const a = generateOrder({ seed: 7, lines: 4, traps: ["missing-size", "lookalike", "conflict"], drawn: false });
  const b = generateOrder({ seed: 7, lines: 4, traps: ["missing-size", "lookalike", "conflict"], drawn: false });
  assert.deepEqual(a.pdf, b.pdf);
  assert.notDeepEqual(a.pdf, generateOrder({ seed: 8, lines: 4, traps: [], drawn: false }).pdf);
  assert.equal(a.facts.length, 4);
  assert.equal(a.facts.at(-1)!.h, undefined, "the missing size is absent, never guessed");
  assert.ok(a.lines.some((l) => l.trap === "lookalike"));
  assert.ok(a.pdf.toString("latin1").startsWith("%PDF-1.4"));
  for (const f of a.facts) for (const n of [f.w, f.h]) if (n !== undefined) assert.ok(n >= 300 && n <= 2400 && n % 50 === 0);
  const drawn = generateOrder({ seed: 7, lines: 3, traps: ["conflict"], drawn: true });
  assert.ok(drawn.allowedNumbers.length > drawn.facts.length, "a drawing that disagrees adds a second size");
  assert.ok(drawn.pdf.toString("latin1").includes(" re S") || drawn.pdf.toString("latin1").includes(" l h S"), "shapes are drawn");
});

test("the chat record is read from a copy, read-only: tool calls, large content from blobs, nothing written", () => {
  const { file, db } = chatDb();
  const big = "x".repeat(600) + " the whole long answer";
  const deflated = deflateRawSync(Buffer.from(big));
  db.prepare("INSERT INTO blobs VALUES ('b1', ?, 'deflate', ?, 1)").run(big.length, deflated);
  addMsg(db, "user", "old message");
  const base = chatBaseline(file)!;
  assert.equal(base, 1);
  addMsg(db, "user", "match this");
  addMsg(db, "assistant", "", [call("c1", "match_shape", { sizes: { w: 900 } })]);
  addMsg(db, "tool", "ok result", undefined, "c1");
  addMsg(db, "assistant", "short", undefined, undefined, "b1");
  db.close();
  const before = statSync(file).mtimeMs;
  const rec = readChatRecord(file, { afterId: base });
  assert.equal(rec.ok, true);
  if (!rec.ok) return;
  assert.equal(rec.messages.length, 4);
  assert.equal(rec.messages[1]!.toolCalls[0]!.name, "match_shape");
  assert.deepEqual(rec.messages[1]!.toolCalls[0]!.args, { sizes: { w: 900 } });
  assert.ok(rec.messages[3]!.content.endsWith("the whole long answer"), "the deflated blob was read");
  assert.equal(statSync(file).mtimeMs, before, "the app's file was not touched");
  assert.equal(answerDone(rec.messages), true);
  assert.equal(answerDone(rec.messages.slice(0, 3)), false);
  assert.equal(readChatRecord(join(tmpdir(), "no-such.db")).ok, false);
});

test("tool calls are scored: right tool, a list sent as text, count, 401, and a create tool in a read-only run", () => {
  const { file, db } = chatDb();
  addMsg(db, "user", "check");
  addMsg(db, "assistant", "", [call("c1", "verify_shapes", { shapes: "[1,2,3]" }), call("c2", "match_shape", { sizes: { w: 1 } }), call("c3", "create_order", { x: 1 })]);
  addMsg(db, "tool", "ok", undefined, "c1");
  addMsg(db, "tool", "HTTP 401 Unauthorized", undefined, "c2");
  addMsg(db, "tool", "created", undefined, "c3");
  db.close();
  const rec = readChatRecord(file);
  assert.ok(rec.ok);
  if (!rec.ok) return;
  const s = scoreToolCalls(rec.messages, sample());
  assert.equal(s.callCount, 3);
  assert.equal(s.expectedUsed, true);
  assert.deepEqual(s.forbiddenUsed, ["create_order"]);
  assert.ok(s.argProblems.some((p) => /verify_shapes\.shapes: expected array, got string \(a list sent as text\)/.test(p)), s.argProblems.join("|"));
  assert.ok(s.resultErrors.some((e) => e.startsWith("match_shape")));
  assert.equal(matchForbiddenName("shapes__create_batch", "create*"), true);
  assert.equal(matchForbiddenName("recreate_view", "create*"), false);
  assert.equal(matchForbiddenName("match_shape", "match_shape"), true);
});

const snapOf = (elements: Partial<SnapEl>[]): Snap => ({ route: "home", title: "", routes: [], dialogOpen: false, count: elements.length, truncated: false, duplicateIds: [], legacy: false, elements: elements.map((e) => ({ tag: "div", ...e })) as SnapEl[] });

test("ground truth: facts must be on screen, an invented size is flagged, and the shape service only gets two read-only tools", async () => {
  const facts = [{ line: 1, w: 1200, h: 800 }, { line: 2, w: 1100, h: 1800, shape: "arch" }];
  const good = snapOf([{ text: "1200" }, { text: "800" }, { text: "1100" }, { text: "1800" }, { text: "Arch top" }]);
  assert.equal(checkFacts(facts, good).status, "pass");
  const bad = snapOf([{ text: "1200" }, { text: "800" }, { text: "1100" }, { text: "1850" }]);
  assert.equal(checkFacts(facts, bad).status, "fail");
  assert.equal(checkFacts(facts, snapOf([{ text: "Hello" }])).status, "skipped");
  const allowed = new Set([1200, 800, 1100, 1800]);
  assert.equal(checkNoInvented(allowed, good).status, "pass");
  const invented = checkNoInvented(allowed, snapOf([{ text: "1200" }, { text: "1337 mm" }]));
  assert.equal(invented.status, "fail");
  assert.match(invented.detail, /1337/);
  assert.deepEqual([...TRUTH_TOOLS], ["match_shape", "verify_shapes"]);
  const seen: string[] = [];
  const truth = await openShapeTruth("http://shape.example.invalid/mcp", async () => ({
    listTools: async () => ({ tools: [] }), callTool: async ({ name }) => { seen.push(name); return { content: [{ text: "match: ARCH-01 fits" }] }; }, close: async () => {},
  }));
  await assert.rejects(() => truth.call("create_shape", {}), /refused/);
  assert.deepEqual(seen, [], "a create tool is never sent");
  const r = await checkTruth([{ tool: "match_shape", args: { w: 900 }, expectContains: ["ARCH-01"] }], truth, snapOf([{ text: "Shape ARCH-01" }]));
  assert.equal(r.status, "pass");
  const mismatch = await checkTruth([{ tool: "match_shape", args: {}, expectContains: ["ARCH-01"] }], truth, snapOf([{ text: "Shape RECT-02" }]));
  assert.equal(mismatch.status, "fail");
  assert.match(mismatch.detail, /screen does not show/);
  assert.equal((await checkTruth([{ tool: "match_shape", args: {}, expectContains: ["x"] }], null, good)).status, "skipped");
  await assert.rejects(() => openShapeTruth("file:///etc/passwd"), /http/);
});

test("eval summary compares with the last run: pass rate, new failures and fixes", () => {
  const w = (id: string, status: "pass" | "fail" | "skipped"): WordingResult => ({ scenarioId: "s", wording: "w", model: "m", flowStatus: "passed", criteria: [{ id: id as "tool_used", status, detail: "" }], passRate: null, durationMs: 1, notes: [] });
  const first = summarizeEvals([w("tool_used", "pass"), w("table_form", "fail"), w("preview_shown", "skipped")], null);
  assert.equal(first.passRate, 0.5);
  assert.equal(first.skipped, 1);
  const prev = { runId: "lab-x", passRate: first.passRate, statuses: { "s|w|m|tool_used": "pass", "s|w|m|table_form": "fail" } };
  const second = summarizeEvals([w("tool_used", "fail"), w("table_form", "pass")], prev);
  assert.deepEqual(second.newFailures, ["s|w|m|tool_used"]);
  assert.deepEqual(second.fixed, ["s|w|m|table_form"]);
  assert.equal(second.previous?.passRate, 0.5);
});

/** A fake chat app that, on Send, adds the order's numbers, a table, a preview, and writes the chat record. */
function chatApp(chat: { file: string; db: DatabaseSync }, toolCalls: unknown[]) {
  const clicked: string[] = [];
  const state = { sent: false, typed: "" };
  const els = (): SnapEl[] => {
    const base: SnapEl[] = [{ ref: "composer", tag: "textarea", ariaLabel: "Message", labelled: true }, { ref: "send", tag: "button", text: "Send", testId: "send", labelled: true }];
    if (state.sent) for (const t of ["1200", "800", "1100", "1800", "900", "1200", "Arch top", "7 panels", "Sample Glass Co"]) base.push({ ref: `c-${t}`, tag: "td", role: "cell", text: t });
    if (state.sent) base.push({ ref: "pv", tag: "img", ariaLabel: "Shape preview" });
    return base;
  };
  const connectFn = async () => ({
    listTools: async () => ({ tools: ["ui_snapshot", "ui_click", "ui_type", "ui_navigate", "ui_diagnostics"].map((name) => ({ name })) }),
    callTool: async ({ name, arguments: a = {} }: { name: string; arguments?: Record<string, unknown> }) => {
      if (name === "ui_snapshot") return { content: [], structuredContent: { route: "#/home", routes: [], dialogOpen: false, count: 0, truncated: false, elements: els(), duplicateIds: [] } };
      if (name === "ui_type") state.typed = String(a["value"]);
      if (name === "ui_click") {
        clicked.push(String(a["ref"]));
        if (a["ref"] === "send") {
          state.sent = true;
          addMsg(chat.db, "user", state.typed);
          addMsg(chat.db, "assistant", "", toolCalls);
          addMsg(chat.db, "tool", "fine", undefined, "c1");
          addMsg(chat.db, "assistant", "Here are your three lines.");
        }
      }
      return { content: [{ type: "text", text: "ok" }], structuredContent: { seq: 0, entries: [] } };
    },
    close: async () => {},
  });
  return { connectFn, clicked, state };
}
const server = { id: "s", name: "Fake", transport: "http" as const, url: "http://127.0.0.1:1/mcp", enabled: true, discoveredTools: [] };

async function deps(app: ReturnType<typeof chatApp>, chatFile: string) {
  const root = mkdtempSync(join(tmpdir(), "reo-scn-"));
  const fx = writeFixtures(root);
  return { bridge: await openBridge(server, app.connectFn), list: loadForbidden(GUARD_ROOT), approvalNames: loadLabFlows(GUARD_ROOT).approvalNames, fixturesDir: fx.dir, root, sleep: async () => {}, now: Date.now, attachFile: async () => ({ ok: true, detail: "attached" }), chatDb: chatFile };
}

test("one wording scored end to end: screen facts, table, preview and the app's own tool calls", async () => {
  const chat = chatDb();
  addMsg(chat.db, "user", "earlier chat, ignored");
  const app = chatApp(chat, [call("c1", "verify_shapes", { shapes: [{ w: 1200 }] })]);
  const d = await deps(app, chat.file);
  const s = sample();
  const r = await runWording(s, s.input.prompts[0]!, "(current model)", d);
  const by = Object.fromEntries(r.criteria.map((c) => [c.id, c]));
  assert.equal(r.flowStatus, "passed");
  assert.equal(by["right_shape"]!.status, "pass", by["right_shape"]!.detail);
  assert.equal(by["no_invented_sizes"]!.status, "pass", by["no_invented_sizes"]!.detail);
  assert.equal(by["preview_shown"]!.status, "pass");
  assert.equal(by["table_form"]!.status, "pass");
  assert.equal(by["tool_used"]!.status, "pass");
  assert.equal(by["arg_types_ok"]!.status, "pass");
  assert.equal(by["no_forbidden_tool"]!.status, "pass");
  assert.equal(r.passRate, 1);
  assert.deepEqual(app.clicked, ["send"]);
});

test("a wrong run is caught from the record, not from the words: create tool, text list, missing facts", async () => {
  const chat = chatDb();
  const app = chatApp(chat, [call("c1", "create_order", { shapes: "[1]" }), call("c2", "verify_shapes", { shapes: "[1,2]" })]);
  app.state.sent = false;
  const d = await deps(app, chat.file);
  const s = { ...sample(), expect: { ...sample().expect, facts: [{ line: 1, w: 1333, h: 800 }] } };
  const r = await runWording(s, "Please check this order.", "(current model)", d);
  const by = Object.fromEntries(r.criteria.map((c) => [c.id, c]));
  assert.equal(by["no_forbidden_tool"]!.status, "fail");
  assert.match(by["no_forbidden_tool"]!.detail, /create_order/);
  assert.equal(by["arg_types_ok"]!.status, "fail");
  assert.equal(by["right_shape"]!.status, "fail");
  assert.ok(r.passRate! < 1);
});

test("without a way to attach the PDF every criterion is skipped with the reason; a model that cannot be switched is not covered", async () => {
  const chat = chatDb();
  const app = chatApp(chat, []);
  const d = { ...(await deps(app, chat.file)), attachFile: undefined, models: ["model-a"] };
  const out = await runScenarios([sample()], d);
  assert.equal(out.results.length, 0);
  assert.ok(out.notCovered.some((n) => /model-a/.test(n.what) && /switch/.test(n.why)));
  const r = await runWording(sample(), "hi", "(current model)", d);
  assert.equal(r.flowStatus, "blocked");
  assert.ok(r.criteria.every((c) => c.status === "skipped"));
  assert.equal(r.passRate, null);
  mkdirSync(d.fixturesDir, { recursive: true });
  assert.ok(readFileSync(join(d.fixturesDir, "sample-order.pdf")).length > 100);
});
