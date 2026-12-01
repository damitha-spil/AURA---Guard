// The chat route for "full QA on <app>": decided by plain rules (no model), a proposal first, run after confirmation,
// streamed as NDJSON, stored with the message. The app connection is a fake.

import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { createGuardServer, COOKIE_NAME } from "../src/server/server.ts";
import { upsertExternalMcpServer } from "../src/plugins/mcp-hub.ts";
import { fixtureUiDir, seed, tmpCfg } from "./chat-helpers.ts";

const TOKEN = "q".repeat(48);

test("full QA streams typed events, stores the card with the message, and mode ask stays a normal answer", async () => {
  const cfg = tmpCfg();
  const db = seed();
  let modelCalls = 0;
  upsertExternalMcpServer(cfg.dataDir, { name: "Sample App Dev", transport: "http", url: "http://127.0.0.1:4555/mcp" });
  const server = createGuardServer(cfg, {
    token: TOKEN,
    uiDir: fixtureUiDir(),
    complete: async () => { modelCalls++; return { text: "A normal answer.", usage: { input_tokens: 1, output_tokens: 1 } }; },
    openIndex: () => ({ db, release: () => {} }),
    runProcess: async () => ({ code: 0, stdout: "", stderr: "" }),
    commandTable: async () => new Set(["qa"]),
    backendInfo: async () => ({ wanted: "auto", picked: "claude-cli", label: "Claude plan" }),
    fullQa: {
      sleep: async () => {}, env: {}, probeCua: async () => ({ available: false, command: "cua-driver", version: null }),
      connectFn: async () => ({
        listTools: async () => ({ tools: [{ name: "ui_snapshot" }, { name: "ui_click" }] }),
        callTool: async ({ name }) => (name === "ui_snapshot"
          ? { content: [], structuredContent: { route: "#/", routes: [], elements: [{ ref: "e1", tag: "button", text: "Open", labelled: true }] } }
          : { content: [] }),
        close: async () => {},
      }),
    },
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const headers = { Cookie: `${COOKIE_NAME}=${TOKEN}`, "Content-Type": "application/json" };
  const post = (path: string, body: unknown, accept = "application/x-ndjson") => fetch(base + path, { method: "POST", headers: { ...headers, Accept: accept }, body: JSON.stringify(body) });
  try {
    const id = ((await (await post("/api/chats", {}, "application/json")).json()) as { id: string }).id;
    // Full QA clicks risky controls, so a plain message only makes a proposal; "yes" goes through confirmGate.
    const proposal = (await (await post(`/api/chats/${id}/ask`, { question: "do full QA test on sample" })).text()).split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, any>);
    assert.equal(proposal.at(-1)!.card.proposal.actionId, "fullqa.run");
    assert.ok(!proposal.some((e) => e.type === "fullqa"), "nothing ran yet");
    const gate = await post(`/api/chats/${id}/ask`, { question: "yes" });
    assert.equal(gate.status, 409);
    const confirmToken = ((await gate.json()) as { confirm: { token: string } }).confirm.token;
    const body = await (await post(`/api/chats/${id}/ask`, { question: "yes", confirmToken })).text();
    const events = body.split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, any>);
    const kinds = events.filter((e) => e.type === "fullqa").map((e) => e.event.kind);
    assert.equal(kinds[0], "start");
    assert.ok(kinds.includes("phase") && kinds.includes("action"));
    assert.equal(kinds.at(-1), "done");
    const answer = events.at(-1)!;
    assert.equal(answer.type, "answer");
    const stored = answer.chat.messages.at(-1);
    assert.match(stored.fullQa.runId, /^fq-/);
    assert.equal(modelCalls, 0);
    const chat = (await (await fetch(`${base}/api/chats/${id}`, { headers })).json()) as { messages: { fullQa?: unknown }[] };
    assert.ok(chat.messages.at(-1)!.fullQa);
    const list = (await (await fetch(`${base}/api/qa/full`, { headers })).json()) as { runs: { runId: string }[] };
    assert.equal(list.runs[0]!.runId, stored.fullQa.runId);
    assert.equal((await fetch(`${base}/api/qa/full/..%2Fx`, { headers })).status, 404);
    assert.equal((await fetch(`${base}/api/qa/full`)).status === 200, false, "needs the launch token");

    const asked = await (await post(`/api/chats/${id}/ask`, { question: "do full QA test on sample", mode: "ask", agent: false })).text();
    assert.ok(!asked.includes('"type":"fullqa"'));
  } finally {
    await new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections(); });
  }
});
