// QA Lab phases 3 and 4 against a fake app: the safe explorer never presses a risky control, flows go through the
// forbidden-action list, and a flow ends at an approval without pressing it. No real app or browser is used.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GUARD_ROOT } from "../src/config.ts";
import { openBridge } from "../src/qa/full-qa-bridge.ts";
import { Explorer } from "../src/qa/full-qa-explore.ts";
import type { ExploreSink } from "../src/qa/full-qa-explore.ts";
import type { SnapEl } from "../src/qa/full-qa-types.ts";
import { loadForbidden } from "../src/qa/safety.ts";
import { writeFixtures, SAMPLE_CUSTOMER, sampleOrderPdf } from "../src/qa/lab/lab-fixtures.ts";
import { loadLabFlows, runFlow } from "../src/qa/lab/lab-flows.ts";
import type { LabFlow } from "../src/qa/lab/lab-types.ts";
import type { McpConnectFn } from "../src/plugins/mcp-hub.ts";

const list = loadForbidden(GUARD_ROOT);
const flowsFile = loadLabFlows(GUARD_ROOT);
const el = (ref: string, text: string, extra: Partial<SnapEl> = {}): SnapEl => ({ ref, tag: "button", testId: ref, text, labelled: true, ...extra });

/** A chat-like app: a message box, Send, a risky Sign out and Save draft, and an order card after a send. */
function fakeChatApp(o: { counts?: boolean } = {}) {
  const clicked: string[] = [];
  const typed: string[] = [];
  const state = { route: "#/home", typedText: false, sent: false, errors: [] as { seq: number; level: string; source: string; text: string }[], seq: 0 };
  const elements = (): SnapEl[] => {
    const base: SnapEl[] = [
      el("composer", "", { tag: "textarea", ariaLabel: "Message", labelled: true }),
      el("send", "Send"),
      el("nav-settings", "Open settings"),
      el("signout", "Sign out"),
      el("savedraft", "Save draft"),
      el("name-field", "", { tag: "input", type: "text", ariaLabel: "Display name", labelled: true }),
      el("ghost", "Ghost", { hidden: true, hiddenReason: "display none" }),
    ];
    if (state.sent) base.push(el("card", `Order for ${SAMPLE_CUSTOMER}`, { tag: "div", role: "cell" }), el("cell-w", "1200", { tag: "td" }), el("approve", "Save to SPIL Glass"));
    return base;
  };
  const connectFn: McpConnectFn = async () => ({
    listTools: async () => ({ tools: ["ui_snapshot", "ui_click", "ui_type", "ui_navigate", "ui_press", "ui_clear", "ui_wait_for", "ui_assert_text", "ui_diagnostics", "ui_begin_run", "ui_end_run"].map((name) => ({ name })) }),
    callTool: async ({ name, arguments: a = {} }) => {
      const ok = { content: [{ type: "text", text: "ok" }] };
      if (name === "ui_snapshot") return { content: [], structuredContent: { route: state.route, routes: ["#/home", "#/settings"], dialogOpen: false, count: 0, truncated: false, elements: elements(), duplicateIds: [] } };
      if (name === "ui_navigate") { state.route = "#/" + String(a["url"]).replace(/^#?\/?/, ""); return ok; }
      if (name === "ui_diagnostics") return { content: [], structuredContent: { seq: state.seq, entries: state.errors } };
      if (name === "ui_type") { typed.push(`${a["ref"]}:${String(a["value"]).slice(0, 30)}`); state.typedText = true; return ok; }
      if (name === "ui_assert_text") return String(a["expected"]).includes(SAMPLE_CUSTOMER) && state.sent && !o.counts ? ok : { isError: true, content: [{ type: "text", text: "text not found" }] };
      if (name === "ui_wait_for") return ok;
      if (name === "ui_click") {
        clicked.push(String(a["ref"]));
        if (a["ref"] === "send" && state.typedText) state.sent = true;
        return ok;
      }
      return ok;
    },
    close: async () => {},
  });
  return { connectFn, clicked, typed, state };
}
const server = { id: "s", name: "Fake", transport: "http" as const, url: "http://127.0.0.1:1/mcp", enabled: true, discoveredTools: [] };

async function explore(app: ReturnType<typeof fakeChatApp>) {
  const bridge = await openBridge(server, app.connectFn);
  const actions: string[] = [];
  const sink: ExploreSink = { action: (a) => { actions.push(`${a.kind}:${a.target}:${a.status}`); }, failure: () => {}, risky: () => {}, route: () => {}, screenshot: async () => undefined };
  const ex = new Explorer({ bridge, sink, list, now: Date.now, sleep: async () => {}, skipRisky: true });
  await ex.run();
  return { ex, actions };
}

test("safe mode presses ordinary controls and lists risky, run-ending, forced and unrelated text fields as not pressed", async () => {
  const app = fakeChatApp();
  const { ex } = await explore(app);
  assert.ok(app.clicked.includes("nav-settings") || ex.out.routes.length > 0);
  for (const bad of ["signout", "savedraft", "ghost", "send"]) assert.ok(!app.clicked.includes(bad), `${bad} must not be pressed in safe mode (pressed: ${app.clicked.join(",")})`);
  const notReached = ex.out.routes.flatMap((r) => r.notReached).map((n) => `${n.label}: ${n.reason}`);
  assert.ok(notReached.some((n) => /Sign out.*not pressed \(safe mode\)/.test(n)), notReached.join(" | "));
  assert.ok(notReached.some((n) => /Save draft.*safe mode/.test(n)));
  assert.ok(notReached.some((n) => /Ghost.*not forced/.test(n)));
  assert.ok(notReached.some((n) => /Display name.*not typed/.test(n)), "a name field could autosave");
  assert.ok(app.typed.some((t) => t.startsWith("composer:")), "the chat box is a safe field to type in");
  assert.ok(!app.typed.some((t) => t.startsWith("name-field")));
});

const orderFlow = (): LabFlow => flowsFile.flows.find((f) => f.id === "order-attach-and-match-shapes")!;

function flowDeps(app: ReturnType<typeof fakeChatApp>, root: string, attach: boolean) {
  return openBridge(server, app.connectFn).then((bridge) => ({
    bridge, list, approvalNames: flowsFile.approvalNames, fixturesDir: writeFixtures(root).dir, root, sleep: async () => {}, now: Date.now,
    attachFile: attach ? async (p: string) => ({ ok: p.endsWith("sample-order.pdf"), detail: "attached" }) : undefined,
  }));
}

test("the order flow attaches the sample PDF, sends, and stops at the approval without pressing it", async () => {
  const app = fakeChatApp();
  const root = mkdtempSync(join(tmpdir(), "reo-flow-"));
  const r = await runFlow(orderFlow(), await flowDeps(app, root, true));
  assert.equal(r.status, "reached-approval", JSON.stringify(r.steps.map((s) => `${s.status}:${s.label}`)));
  assert.match(r.approval!.label, /Save to SPIL Glass/);
  assert.ok(app.clicked.includes("send"));
  assert.ok(!app.clicked.includes("approve"), "the approval control was never pressed");
  assert.ok(app.typed.some((t) => t.startsWith("composer:Please read")));
});

test("without a way to attach a file the flow is blocked with the fix, never passed", async () => {
  const app = fakeChatApp();
  const r = await runFlow(orderFlow(), await flowDeps(app, mkdtempSync(join(tmpdir(), "reo-flow-")), false));
  assert.equal(r.status, "blocked");
  assert.match(r.reason!, /dev:qa|ui_set_files/);
  assert.equal(app.clicked.length, 0);
  assert.ok(r.steps.some((s) => s.status === "skipped"));
});

test("a flow step that would press a hard-blocked control is refused", async () => {
  const app = fakeChatApp();
  const flow: LabFlow = { id: "x", title: "x", requires: [], fixtures: [], steps: [{ do: "navigate", route: "#/home" }, { do: "type", match: { role: "textbox" }, value: "hi" }, { do: "click", match: { text: "Send" } }, { do: "click", match: { text: "Save to SPIL Glass" } }] };
  const r = await runFlow(flow, { ...(await flowDeps(app, mkdtempSync(join(tmpdir(), "reo-flow-")), true)), approvalNames: [] });
  assert.equal(r.status, "blocked");
  assert.match(r.reason!, /hard-blocked|save, submit or delete|forbidden/i);
  assert.ok(!app.clicked.includes("approve"));
});

test("a missing sample file blocks the flow before it starts; a text count the snapshot cannot give is blocked", async () => {
  const app = fakeChatApp();
  const root = mkdtempSync(join(tmpdir(), "reo-flow-"));
  const deps = await flowDeps(app, root, true);
  const missing = await runFlow({ id: "m", title: "m", requires: [], fixtures: ["nope.pdf"], steps: [{ do: "navigate", route: "#/home" }] }, deps);
  assert.equal(missing.status, "blocked");
  assert.match(missing.reason!, /missing/);
  const counted = await runFlow({ id: "c", title: "c", requires: [], fixtures: [], steps: [{ do: "wait_text", text: "never shown anywhere", minCount: 2, timeoutMs: 1000 }] }, deps);
  assert.equal(counted.status, "blocked");
  assert.match(counted.reason!, /Could not count/);
});

test("an approval control already on screen before the flow starts is not 'reached' by it", async () => {
  const app = fakeChatApp();
  app.state.sent = true; // the order card and its approval button are there from the start
  const root = mkdtempSync(join(tmpdir(), "reo-flow-"));
  const flow: LabFlow = { id: "b", title: "b", requires: [], fixtures: [], steps: [{ do: "navigate", route: "#/home" }, { do: "assert_visible", match: { text: "Send" } }] };
  const r = await runFlow(flow, await flowDeps(app, root, true));
  assert.equal(r.status, "passed", JSON.stringify(r.steps));
});

test("fixtures are invented, deterministic and a valid PDF", () => {
  const a = sampleOrderPdf();
  const b = sampleOrderPdf();
  assert.deepEqual(a, b);
  const text = a.toString("latin1");
  assert.ok(text.startsWith("%PDF-1.4") && text.trimEnd().endsWith("%%EOF"));
  assert.ok(text.includes("Sample Glass Co") && text.includes("1200 x 800"));
  const xref = Number(/startxref\n(\d+)/.exec(text)![1]);
  assert.equal(text.slice(xref, xref + 4), "xref", "the cross-reference offset is right");
});
