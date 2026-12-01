// Chat tools, groups "visual" and "clarify": plain data in, plain cards out; caps and validation.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CLARIFY_TOOLS, clarifyNeedsInput } from "../src/chat/actions/tools-clarify.ts";
import { MAX_CHART_POINTS, MAX_CHART_SERIES, MAX_DIAGRAM_EDGES, MAX_DIAGRAM_NODES, VISUAL_TOOLS } from "../src/chat/actions/tools-visual.ts";
import { ToolRefusal } from "../src/chat/actions/tool-types.ts";
import type { ToolDef } from "../src/chat/actions/tool-types.ts";
import { makeToolCtx } from "../src/chat/actions/workspace.ts";
import { tmpCfg } from "./chat-helpers.ts";

const ctx = makeToolCtx(tmpCfg());
const chart = VISUAL_TOOLS.find((t) => t.id === "show_chart")!;
const diagram = VISUAL_TOOLS.find((t) => t.id === "show_diagram")!;
const refused = (t: ToolDef, args: Record<string, unknown>): Promise<void> => assert.rejects(() => t.run(args, ctx), ToolRefusal);

test("show_chart draws what it is given, as data", async () => {
  const r = await chart.run({ kind: "bar", title: "Passes", labels: ["Mon", "Tue"], series: [{ name: "Quick", values: [3, 5] }] }, ctx);
  assert.equal(r.ok, true);
  assert.equal(r.card?.kind, "chart");
  assert.deepEqual(r.card?.chart?.series[0]?.values, [3, 5]);
  assert.equal(chart.risk, "read");
  assert.equal(chart.confirm, false);
});

test("show_chart refuses missing data, non-numbers, wrong lengths, markup and over-cap input", async () => {
  await refused(chart, { labels: ["a"], series: [] });
  await refused(chart, { series: [{ name: "x", values: [1] }] });
  await refused(chart, { labels: ["a", "b"], series: [{ name: "x", values: [1] }] });
  await refused(chart, { labels: ["a"], series: [{ name: "x", values: [Number.NaN] }] });
  await refused(chart, { labels: ["a"], series: [{ name: "x", values: ["4"] }] });
  await refused(chart, { labels: ["<b>a</b>"], series: [{ name: "x", values: [1] }] });
  await refused(chart, { kind: "radar", labels: ["a"], series: [{ name: "x", values: [1] }] });
  await refused(chart, { kind: "pie", labels: ["a", "b"], series: [{ name: "x", values: [1, -2] }] });
  const labels = Array.from({ length: MAX_CHART_POINTS + 1 }, (_, i) => `p${i}`);
  await refused(chart, { labels, series: [{ name: "x", values: labels.map(() => 1) }] });
  const many = Array.from({ length: MAX_CHART_SERIES + 1 }, (_, i) => ({ name: `s${i}`, values: [1] }));
  await refused(chart, { labels: ["a"], series: many });
  const okLabels = Array.from({ length: MAX_CHART_POINTS }, (_, i) => `p${i}`);
  const ok = await chart.run({ kind: "line", labels: okLabels, series: [{ name: "x", values: okLabels.map((_, i) => i) }] }, ctx);
  assert.equal(ok.card?.chart?.labels.length, MAX_CHART_POINTS);
});

test("show_diagram checks ids, links and caps and never builds markup", async () => {
  const r = await diagram.run({ title: "Flow", nodes: [{ id: "a", label: "Start" }, { id: "b", label: "End" }], edges: [{ from: "a", to: "b", label: "then" }] }, ctx);
  assert.equal(r.card?.kind, "diagram");
  assert.equal(r.card?.diagram?.edges[0]?.label, "then");
  await refused(diagram, { nodes: [] });
  await refused(diagram, { nodes: [{ id: "a b", label: "x" }] });
  await refused(diagram, { nodes: [{ id: "a", label: "x" }, { id: "a", label: "y" }] });
  await refused(diagram, { nodes: [{ id: "a", label: "<img src=x>" }] });
  await refused(diagram, { nodes: [{ id: "a", label: "x" }], edges: [{ from: "a", to: "zzz" }] });
  const nodes = Array.from({ length: MAX_DIAGRAM_NODES + 1 }, (_, i) => ({ id: `n${i}`, label: `n${i}` }));
  await refused(diagram, { nodes });
  const some = nodes.slice(0, 3);
  const edges = Array.from({ length: MAX_DIAGRAM_EDGES + 1 }, () => ({ from: "n0", to: "n1" }));
  await refused(diagram, { nodes: some, edges });
});

test("clarify gives the ask_user shape and needs 2 to 5 choices", async () => {
  const n = clarifyNeedsInput({ question: "Which repo?", options: ["alpha", "beta", "gamma", "d", "e", "f"] });
  assert.equal(n?.options.length, 5);
  assert.deepEqual(n?.options[0], { id: "o0", label: "alpha", value: "alpha" });
  assert.equal(clarifyNeedsInput({ question: "Which?", options: ["only one"] }), null);
  assert.equal(clarifyNeedsInput({ question: "", options: ["a", "b"] }), null);
  const t = CLARIFY_TOOLS[0]!;
  const r = await t.run({ question: "Which repo?", options: ["alpha", "beta"] }, ctx);
  assert.equal(r.card?.kind, "clarify");
  assert.equal(r.card?.rows?.length, 2);
  await assert.rejects(() => t.run({ question: "x", options: ["a"] }, ctx), ToolRefusal);
  assert.equal(t.risk, "read");
});
