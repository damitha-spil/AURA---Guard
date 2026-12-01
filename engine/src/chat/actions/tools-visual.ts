// Chat tools, group "visual": show_chart and show_diagram draw inline in the chat. The server sends plain data
// (CardChart, CardDiagram); the screen draws it. No HTML or SVG text is ever produced here. The numbers must come
// in the call: these tools never fill in values of their own.

import type { CardChart, CardDiagram } from "./chat-card.ts";
import { clip } from "./chat-card.ts";
import { ToolRefusal, argList, argText } from "./tool-types.ts";
import type { ToolDef, ToolResult } from "./tool-types.ts";

export const MAX_CHART_POINTS = 60;
export const MAX_CHART_SERIES = 6;
export const MAX_DIAGRAM_NODES = 40;
export const MAX_DIAGRAM_EDGES = 80;
const MAX_LABEL = 60;
const NODE_ID = /^[A-Za-z0-9_-]{1,32}$/;
/** Markup characters are refused in every label, so nothing can carry HTML to the screen. */
const MARKUP = /[<>]/;

const label = (v: unknown, what: string): string => {
  const s = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : typeof v === "number" ? String(v) : "";
  if (!s) throw new ToolRefusal(`${what} cannot be empty.`);
  if (MARKUP.test(s)) throw new ToolRefusal(`${what} cannot contain < or >.`);
  return s.slice(0, MAX_LABEL);
};

export function buildChart(args: Record<string, unknown>): CardChart {
  const kind = argText(args, "kind", 10) || "bar";
  if (kind !== "bar" && kind !== "line" && kind !== "pie") throw new ToolRefusal("kind must be bar, line or pie.");
  const labelsIn = argList(args, "labels", MAX_CHART_POINTS + 1);
  const seriesIn = argList(args, "series", MAX_CHART_SERIES + 1);
  if (labelsIn.length === 0 || seriesIn.length === 0) throw new ToolRefusal("Give the labels and the numbers to draw. I do not make up values.");
  if (labelsIn.length > MAX_CHART_POINTS) throw new ToolRefusal(`A chart can show at most ${MAX_CHART_POINTS} points.`);
  if (seriesIn.length > MAX_CHART_SERIES) throw new ToolRefusal(`A chart can show at most ${MAX_CHART_SERIES} series.`);
  const labels = labelsIn.map((l) => label(l, "A label"));
  const series = seriesIn.map((s, i) => {
    const o = (s && typeof s === "object" ? s : {}) as Record<string, unknown>;
    const values = Array.isArray(o["values"]) ? (o["values"] as unknown[]) : [];
    if (values.length !== labels.length) throw new ToolRefusal(`Series ${i + 1} needs ${labels.length} numbers, one for each label.`);
    const nums = values.map((v) => {
      if (typeof v !== "number" || !Number.isFinite(v)) throw new ToolRefusal(`Series ${i + 1} holds a value that is not a number.`);
      return v;
    });
    return { name: label(o["name"] ?? `Series ${i + 1}`, "A series name"), values: nums };
  });
  if (kind === "pie" && (series.length !== 1 || series[0]!.values.some((v) => v < 0))) throw new ToolRefusal("A pie chart takes one series of numbers that are not negative.");
  return { kind, title: label(argText(args, "title", 200) || "Chart", "The title"), labels, series };
}

export function buildDiagram(args: Record<string, unknown>): CardDiagram {
  const nodesIn = argList(args, "nodes", MAX_DIAGRAM_NODES + 1);
  const edgesIn = argList(args, "edges", MAX_DIAGRAM_EDGES + 1);
  if (nodesIn.length === 0) throw new ToolRefusal("Give at least one node.");
  if (nodesIn.length > MAX_DIAGRAM_NODES) throw new ToolRefusal(`A diagram can show at most ${MAX_DIAGRAM_NODES} nodes.`);
  if (edgesIn.length > MAX_DIAGRAM_EDGES) throw new ToolRefusal(`A diagram can show at most ${MAX_DIAGRAM_EDGES} links.`);
  const ids = new Set<string>();
  const nodes = nodesIn.map((n) => {
    const o = (n && typeof n === "object" ? n : {}) as Record<string, unknown>;
    const id = typeof o["id"] === "string" ? o["id"] : "";
    if (!NODE_ID.test(id)) throw new ToolRefusal("Node ids use letters, digits, dashes and underscores only (up to 32).");
    if (ids.has(id)) throw new ToolRefusal(`The node id "${id}" is used twice.`);
    ids.add(id);
    return { id, label: label(o["label"] ?? id, "A node label") };
  });
  const edges = edgesIn.map((e) => {
    const o = (e && typeof e === "object" ? e : {}) as Record<string, unknown>;
    const from = typeof o["from"] === "string" ? o["from"] : "";
    const to = typeof o["to"] === "string" ? o["to"] : "";
    if (!ids.has(from) || !ids.has(to)) throw new ToolRefusal("Every link must join two nodes that are in the list.");
    const text = o["label"] === undefined ? undefined : label(o["label"], "A link label");
    return { from, to, ...(text ? { label: text } : {}) };
  });
  return { title: label(argText(args, "title", 200) || "Diagram", "The title"), nodes, edges };
}

const showChart: ToolDef = {
  id: "show_chart", group: "visual", title: "Draw a chart",
  description: "Draws a bar, line or pie chart in the chat from numbers you give.",
  more: "Up to 60 points and 6 series. Every value must be a number given in the request; the tool never invents data. Labels cannot hold markup.",
  inputs: [
    { name: "kind", type: "text", required: false, about: "bar (default), line or pie." },
    { name: "title", type: "text", required: false, about: "Chart title." },
    { name: "labels", type: "list", required: true, about: "One label for each point." },
    { name: "series", type: "list", required: true, about: "[{name, values:[numbers]}]" },
  ],
  risk: "read", confirm: false,
  run: async (args): Promise<ToolResult> => {
    const chart = buildChart(args);
    return { ok: true, text: `Drew a ${chart.kind} chart: ${clip(chart.title, 80)}.`, card: { kind: "chart", title: chart.title, status: "done", chart } };
  },
};

const showDiagram: ToolDef = {
  id: "show_diagram", group: "visual", title: "Draw a diagram",
  description: "Draws boxes and arrows in the chat from the nodes and links you give.",
  more: "Up to 40 nodes and 80 links. Node ids are plain words; labels cannot hold markup. Every link must join two listed nodes.",
  inputs: [
    { name: "title", type: "text", required: false, about: "Diagram title." },
    { name: "nodes", type: "list", required: true, about: "[{id, label}]" },
    { name: "edges", type: "list", required: false, about: "[{from, to, label?}]" },
  ],
  risk: "read", confirm: false,
  run: async (args): Promise<ToolResult> => {
    const diagram = buildDiagram(args);
    return { ok: true, text: `Drew a diagram: ${clip(diagram.title, 80)}.`, card: { kind: "diagram", title: diagram.title, status: "done", diagram } };
  },
};

export const VISUAL_TOOLS: ToolDef[] = [showChart, showDiagram];
