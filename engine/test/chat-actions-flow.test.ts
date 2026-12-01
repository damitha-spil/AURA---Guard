// Chat flows through the real server with fakes: a question or a complaint starts nothing, an instruction becomes a proposal,
// "yes" shows what will happen through confirmGate, and only then does the QA Lab (fake process and fake app) or a command
// (fake child) run, with live progress and a result card. No real app, build, shell or network is used.

import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { GUARD_ROOT } from "../src/config.ts";
import { upsertExternalMcpServer } from "../src/plugins/mcp-hub.ts";
import type { SnapEl } from "../src/qa/full-qa-types.ts";
import { analyzeRepo } from "../src/qa/lab/lab-learn.ts";
import type { RepoSnapshot } from "../src/qa/lab/lab-learn.ts";
import type { ChildLike } from "../src/qa/lab/lab-process.ts";
import { listLabRuns } from "../src/qa/lab/lab-report.ts";
import { COOKIE_NAME, createGuardServer } from "../src/server/server.ts";
import { fixtureUiDir, seed, tmpCfg } from "./chat-helpers.ts";

const TOKEN = "f".repeat(48);
type Ev = Record<string, any>;

class FakeChild extends EventEmitter {
  pid = 77;
  stdout = new PassThrough();
  stderr = new PassThrough();
  kill(): boolean { return true; }
  end(code: number | null = 0): void { this.emit("exit", code, null); }
}

function snapshot(repoPath: string): RepoSnapshot {
  const files: Record<string, string> = {
    "package.json": JSON.stringify({ scripts: { dev: "cargo tauri dev" } }),
    "src/router.ts": 'export const ROUTES = ["home"] as const;\n',
    "docs/qa.md": "# QA\n\nThe QA MCP of the dev app listens on http://127.0.0.1:4555/mcp.\n",
    "README.md": "# Demo\n\nA demo app for tests.\n",
    "src-tauri/tauri.conf.json": JSON.stringify({ productName: "Demo App", identifier: "com.example.demo" }),
  };
  return { repoName: "demo", repoPath, commit: "a".repeat(40), dirty: false, dirtyHash: "", files: Object.keys(files), read: (p) => files[p] ?? null };
}

async function boot() {
  const cfg = tmpCfg();
  const db = seed();
  const repoPath = mkdtempSync(join(tmpdir(), "reo-flow-repo-"));
  cfg.repos = [{ id: "demo", path: repoPath }];
  const dataDir = mkdtempSync(join(tmpdir(), "reo-flow-app-"));
  mkdirSync(join(dataDir, "agents"), { recursive: true });
  writeFileSync(join(dataDir, "config.json"), '{"theme":"dark"}');
  const counts = { model: 0, spawn: 0, connect: 0, shell: 0 };
  let child: FakeChild | null = null;
  upsertExternalMcpServer(cfg.dataDir, { name: "Sample App Dev", transport: "http", url: "http://127.0.0.1:4555/mcp" });
  const els: SnapEl[] = [{ ref: "ok", tag: "button", text: "Show tips", labelled: true }];
  const mcp = async () => {
    counts.connect++;
    return {
      listTools: async () => ({ tools: ["ui_snapshot", "ui_click", "ui_type", "ui_navigate", "ui_press", "ui_diagnostics", "ui_begin_run", "ui_end_run"].map((name) => ({ name })) }),
      callTool: async ({ name }: { name: string }) => (name === "ui_snapshot"
        ? { content: [], structuredContent: { route: "#/home", routes: ["#/home"], dialogOpen: false, count: 0, truncated: false, elements: els, duplicateIds: [] } }
        : { content: [{ type: "text", text: "ok" }], structuredContent: { seq: 0, entries: [] } }),
      close: async () => {},
    };
  };
  const shellChild = (): FakeChild => {
    const c = new FakeChild();
    setImmediate(() => { c.stdout.write("nothing to commit, working tree clean\n"); setImmediate(() => c.end(0)); });
    return c;
  };
  const shellCalls: string[][] = [];
  const server = createGuardServer(cfg, {
    token: TOKEN, uiDir: fixtureUiDir(),
    complete: async () => { counts.model++; return { text: "A normal answer.", usage: { input_tokens: 1, output_tokens: 1 } }; },
    openIndex: () => ({ db, release: () => {} }),
    runProcess: async () => ({ code: 0, stdout: "", stderr: "" }),
    commandTable: async () => new Set(["qa"]),
    backendInfo: async () => ({ wanted: "auto", picked: "claude-cli", label: "Claude plan" }),
    chatTools: {
      git: { branch: async () => "feature", dirty: async () => false },
      command: { shellProgram: () => "fake-shell", env: { PATH: "x" }, spawnFn: (program, args) => { counts.shell++; shellCalls.push([program, ...args]); return shellChild() as unknown as ChildLike; } },
    },
    fullQa: { sleep: async () => {}, env: {}, probeCua: async () => ({ available: false, command: "cua-driver", version: null }), connectFn: mcp },
    qaLab: {
      learn: async () => ({ ...analyzeRepo(snapshot(repoPath), { root: GUARD_ROOT }), cached: false }),
      spawnFn: () => { counts.spawn++; child = new FakeChild(); const c = child; setImmediate(() => c.stderr.write("[qa-mcp] listening on http://127.0.0.1:4555/mcp\n")); return c as unknown as ChildLike; },
      killTree: async () => { child?.end(1); },
      connectFn: async () => { if (!child) throw new Error("connection refused"); return mcp(); },
      sleep: () => new Promise<void>((r) => setImmediate(r)), env: {}, probeCdp: async () => { throw new Error("no debugging port"); },
      busy: async () => [], lowMemory: () => false, appDirs: [{ id: "data", root: dataDir }], readyTimeoutMs: 20_000,
    },
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const headers = { Cookie: `${COOKIE_NAME}=${TOKEN}`, "Content-Type": "application/json" };
  const post = (path: string, body: unknown, accept = "application/x-ndjson") => fetch(base + path, { method: "POST", headers: { ...headers, Accept: accept }, body: JSON.stringify(body) });
  const id = ((await (await post("/api/chats", {}, "application/json")).json()) as { id: string }).id;
  const ask = async (question: string, extra: Record<string, unknown> = {}) => {
    const res = await post(`/api/chats/${id}/ask`, { question, ...extra });
    const text = await res.text();
    if (res.status === 409) return { status: 409, events: [] as Ev[], confirm: (JSON.parse(text) as { confirm: { token: string; what: string; where: string; sends: string } }).confirm };
    return { status: res.status, events: text.split("\n").filter(Boolean).map((l) => JSON.parse(l) as Ev), confirm: null };
  };
  const chat = async () => (await (await fetch(`${base}/api/chats/${id}`, { headers })).json()) as { messages: { role: string; text: string; card?: Ev; needsInput?: Ev }[] };
  const close = () => new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections(); });
  return { cfg, counts, shellCalls, ask, chat, close, base, headers, post, id };
}
const last = (events: Ev[]): Ev => events.at(-1)!;

test("a question and a complaint start nothing (the two messages from the bug report)", async () => {
  const t = await boot();
  try {
    const q = await t.ask("can you QA something?");
    assert.equal(q.status, 200);
    assert.equal(last(q.events).type, "answer");
    assert.equal(q.events.filter((e) => e.type === "card").length, 0);
    assert.match(String(last(q.events).text), /will not start anything until you tell me/i);
    assert.ok((last(q.events).needsInput as Ev).options.length >= 2, "it offers the ways to QA as choices");
    const c = await t.ask("i havent told you to QA yet i just asked");
    assert.equal(last(c.events).type, "answer");
    assert.match(String(last(c.events).text), /nothing was started/i);
    assert.deepEqual({ ...t.counts }, { model: 0, spawn: 0, connect: 0, shell: 0 }, "no model call, no app, no connection, no shell");
    const stored = await t.chat();
    assert.equal(stored.messages.length, 4);
  } finally { await t.close(); }
});

test("what can you do is answered from the catalogue", async () => {
  const t = await boot();
  try {
    const a = await t.ask("what can you do?");
    const text = String(last(a.events).text);
    assert.match(text, /\*\*Test an app\*\*/);
    assert.match(text, /Run the QA Lab/);
    assert.match(text, /@qa/);
    assert.equal(t.counts.model, 0);
    const catalog = (await (await fetch(`${t.base}/api/tools/catalog`, { headers: t.headers })).json()) as { groups: { id: string; tools: unknown[] }[]; settings: Record<string, boolean>; chatActions: unknown[] };
    assert.equal(catalog.groups.length, 8);
    assert.deepEqual(catalog.settings, { network: false, shell: false, autoReadOnlyCommands: false });
    assert.ok(catalog.chatActions.length > 10);
  } finally { await t.close(); }
});

test("an instruction is a proposal; yes asks through confirmGate; only then the QA Lab runs, with progress and a result card", async () => {
  const t = await boot();
  try {
    const p = await t.ask("run the lab on demo");
    const card = last(p.events).card as Ev;
    assert.equal(last(p.events).type, "answer");
    assert.equal(card.status, "proposed");
    assert.equal(card.proposal.actionId, "lab.run");
    assert.equal(t.counts.spawn, 0, "a proposal starts nothing");

    const first = await t.ask("Yes, run it");
    assert.equal(first.status, 409, "confirmGate asks first");
    assert.match(first.confirm!.what, /development command/);
    assert.match(first.confirm!.where, /cargo tauri dev/);
    assert.match(first.confirm!.sends, /only ordinary controls are pressed/);
    assert.equal(t.counts.spawn, 0);
    assert.equal((await t.chat()).messages.length, 2, "the unconfirmed 'yes' left no trace in the chat");

    const run = await t.ask("Yes, run it", { confirmToken: first.confirm!.token });
    assert.equal(run.status, 200);
    const cards = run.events.filter((e) => e.type === "card");
    assert.ok(cards.length >= 1, "live progress cards were streamed");
    assert.equal((cards[0]!.card as Ev).kind, "lab-run");
    assert.equal((cards[0]!.card as Ev).stoppable.kind, "lab");
    const done = last(run.events);
    assert.equal(done.type, "answer");
    assert.equal(done.card.kind, "lab-report");
    assert.ok(["passed", "incomplete", "failed"].includes(done.card.facts[0].value));
    assert.equal(t.counts.spawn, 1);
    assert.equal(listLabRuns(t.cfg.dataDir).length, 1);
    const stored = await t.chat();
    assert.equal(stored.messages.at(-1)!.card!.kind, "lab-report");

    const again = await t.ask("Yes, run it");
    assert.equal(again.status, 200, "the finished card is not waiting any more, so a plain yes is an ordinary message");
    assert.equal(t.counts.spawn, 1);
  } finally { await t.close(); }
});

test("a read action runs at once and answers with a card; a polite question about it gets the same", async () => {
  const t = await boot();
  try {
    const a = await t.ask("show the open defects");
    assert.equal(last(a.events).card.kind, "defects");
    const b = await t.ask("can you show the open defects?");
    assert.equal(last(b.events).card.kind, "defects");
    const lab = await t.ask("can you run the lab on demo?");
    assert.equal(last(lab.events).card, undefined, "a question about a risky action is an answer with an offer");
    assert.ok((last(lab.events).needsInput as Ev).options[0].value.includes("run the lab on demo"));
    assert.equal(t.counts.spawn, 0);
  } finally { await t.close(); }
});

test("Full QA is a proposal first, and runs only after confirmation", async () => {
  const t = await boot();
  try {
    const p = await t.ask("do full QA test on sample");
    assert.equal(last(p.events).card.proposal.actionId, "fullqa.run");
    assert.equal(p.events.filter((e) => e.type === "fullqa").length, 0);
    assert.equal(t.counts.connect, 0);
    const first = await t.ask("yes");
    assert.equal(first.status, 409);
    assert.match(first.confirm!.what, /Click through every control/);
    const run = await t.ask("yes", { confirmToken: first.confirm!.token });
    const kinds = run.events.filter((e) => e.type === "fullqa").map((e) => e.event.kind);
    assert.equal(kinds[0], "start");
    assert.equal(kinds.at(-1), "done");
    assert.equal(last(run.events).type, "answer");
    assert.equal(t.counts.model, 0);
  } finally { await t.close(); }
});

test("a command: refused while Terminal is off, shown first when on, blocked rules refuse, runs only after confirmation", async () => {
  const t = await boot();
  try {
    const off = await t.ask("run git status in demo");
    assert.match(String(last(off.events).text), /Terminal is off/);
    assert.equal(t.counts.shell, 0);

    const put = await fetch(`${t.base}/api/tools/settings`, { method: "PUT", headers: t.headers, body: JSON.stringify({ shell: true }) });
    assert.deepEqual(await put.json(), { network: false, shell: true, autoReadOnlyCommands: false });

    const p = await t.ask("run git status in demo");
    const card = last(p.events).card as Ev;
    assert.equal(card.proposal.command, "git status");
    assert.match(card.proposal.where, /demo/);
    assert.equal(t.counts.shell, 0, "shown, not run");

    const blocked = await t.ask("run git push --force origin feature in demo");
    assert.match(String(last(blocked.events).text), /will not do that/i);
    assert.equal(blocked.events.filter((e) => e.card?.proposal).length, 0);

    const p2 = await t.ask("run git status in demo");
    assert.equal(last(p2.events).card.status, "proposed");
    const first = await t.ask("yes");
    assert.equal(first.status, 409);
    assert.match(first.confirm!.what, /Run this PowerShell command/);
    assert.match(first.confirm!.sends, /git status/);
    assert.equal(t.counts.shell, 0);
    const run = await t.ask("yes", { confirmToken: first.confirm!.token });
    const done = last(run.events);
    assert.equal(done.type, "answer");
    assert.equal(done.card.kind, "command");
    assert.equal(done.card.output.exitCode, 0);
    assert.match(done.card.explain, /no uncommitted changes/);
    assert.equal(t.counts.shell, 1);
    assert.deepEqual(t.shellCalls[0]!.slice(0, 4), ["fake-shell", "-NoProfile", "-NonInteractive", "-Command"]);
  } finally { await t.close(); }
});

test("tools routes: settings validate, the stop route checks its id", async () => {
  const t = await boot();
  try {
    const bad = await fetch(`${t.base}/api/chat/command/stop`, { method: "POST", headers: t.headers, body: JSON.stringify({ id: "../x" }) });
    assert.equal(bad.status, 400);
    const none = (await (await fetch(`${t.base}/api/chat/command/stop`, { method: "POST", headers: t.headers, body: JSON.stringify({ id: "a".repeat(16) }) })).json()) as { found: boolean };
    assert.equal(none.found, false);
    const noToken = await fetch(`${t.base}/api/tools/catalog`);
    assert.notEqual(noToken.status, 200, "needs the launch token");
    const cap = (await (await fetch(`${t.base}/api/chat/capabilities`, { headers: t.headers })).json()) as { text: string; capabilities: unknown[] };
    assert.match(cap.text, /Test an app/);
    assert.ok(cap.capabilities.length > 50);
  } finally { await t.close(); }
});
