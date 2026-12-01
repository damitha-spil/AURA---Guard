// The card REO shows in the chat when it did something (or offers to): a QA Lab run, a command, a list of
// pull requests, a made file, a chart. It draws the plain fields of ChatCard (lib/chat-card.ts) and nothing the
// server sends as markup. No inline styles: bars and charts are SVG with attributes, colours are Tailwind classes.
import * as React from "react";
import { AlertTriangle, Check, CircleSlash, FileText, Loader2, Square, X } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { apiPost } from "@/lib/api";
import { formatBytes, TONE_TEXT } from "@/lib/chat-card";
import type { CardChart, CardDiagram, CardFileInfo, CardOutput, CardStatus, ChatCard } from "@/lib/chat-card";
import { cn } from "@/lib/utils";

const STATUS_LABEL: Record<CardStatus, string> = { proposed: "Waiting for you", running: "Working", done: "Done", failed: "Did not work", stopped: "Stopped", info: "" };
const SERIES_FILL = ["fill-chart-1", "fill-chart-2", "fill-chart-3", "fill-chart-4", "fill-chart-5"] as const;
const SERIES_STROKE = ["stroke-chart-1", "stroke-chart-2", "stroke-chart-3", "stroke-chart-4", "stroke-chart-5"] as const;
const SERIES_BG = ["bg-chart-1", "bg-chart-2", "bg-chart-3", "bg-chart-4", "bg-chart-5"] as const;

function StatusIcon({ status }: { status: CardStatus }) {
  if (status === "running") return <Loader2 aria-hidden className="size-4 shrink-0 animate-spin motion-reduce:animate-none" />;
  if (status === "done") return <Check aria-hidden className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />;
  if (status === "failed") return <X aria-hidden className="text-destructive size-4 shrink-0" />;
  if (status === "stopped") return <CircleSlash aria-hidden className="text-muted-foreground size-4 shrink-0" />;
  if (status === "proposed") return <AlertTriangle aria-hidden className="size-4 shrink-0 text-amber-600 dark:text-amber-400" />;
  return null;
}

function Progress({ done, total, label }: { done: number; total: number; label: string }) {
  const width = total > 0 ? Math.max(4, Math.min(400, Math.round((done / total) * 400))) : 4;
  return (
    <div className="flex flex-col gap-1">
      <svg viewBox="0 0 400 5" className="h-1.5 w-full" role="img" aria-label={`${label}: ${done} of ${total}`}>
        <rect x="0" y="0" width="400" height="5" rx="2.5" className="fill-muted" />
        <rect x="0" y="0" width={width} height="5" rx="2.5" className="fill-primary" />
      </svg>
      <span className="text-muted-foreground text-xs">{label} ({done}/{total})</span>
    </div>
  );
}

/** A bar, line or pie drawn from numbers. Labels are text nodes, so nothing from the server is read as markup. */
export function ChartView({ chart }: { chart: CardChart }) {
  const series = chart.series.slice(0, 5);
  const labels = chart.labels.slice(0, 30);
  const values = series.flatMap((s) => s.values.slice(0, labels.length).filter((v) => Number.isFinite(v)));
  const max = Math.max(1, ...values);
  const W = 400, H = 160, PAD = 24;
  const plotW = W - PAD * 2, plotH = H - PAD * 2;
  const x = (i: number) => PAD + (labels.length <= 1 ? plotW / 2 : (i / (labels.length - 1)) * plotW);
  let body: React.ReactNode = null;
  if (chart.kind === "pie") {
    const vals = (series[0]?.values ?? []).slice(0, labels.length).map((v) => Math.max(0, Number.isFinite(v) ? v : 0));
    const total = vals.reduce((a, b) => a + b, 0) || 1;
    let angle = -Math.PI / 2;
    body = vals.map((v, i) => {
      const a2 = angle + (v / total) * Math.PI * 2;
      const large = a2 - angle > Math.PI ? 1 : 0;
      const p = (a: number) => `${(80 + Math.cos(a) * 60).toFixed(1)} ${(80 + Math.sin(a) * 60).toFixed(1)}`;
      const d = v / total >= 0.9999 ? "M80 20 A60 60 0 1 1 79.9 20 Z" : `M80 80 L${p(angle)} A60 60 0 ${large} 1 ${p(a2)} Z`;
      angle = a2;
      return <path key={i} d={d} className={cn(SERIES_FILL[i % 5], "stroke-background")} strokeWidth="1" />;
    });
  } else if (chart.kind === "line") {
    body = series.map((s, si) => {
      const pts = s.values.slice(0, labels.length).map((v, i) => `${x(i).toFixed(1)},${(H - PAD - (Math.max(0, v) / max) * plotH).toFixed(1)}`).join(" ");
      return <polyline key={si} points={pts} fill="none" strokeWidth="2" className={SERIES_STROKE[si % 5]} />;
    });
  } else {
    const groupW = plotW / Math.max(1, labels.length);
    const barW = Math.max(2, (groupW * 0.8) / Math.max(1, series.length));
    body = series.map((s, si) =>
      s.values.slice(0, labels.length).map((v, i) => {
        const h = (Math.max(0, v) / max) * plotH;
        return <rect key={`${si}-${i}`} x={PAD + i * groupW + groupW * 0.1 + si * barW} y={H - PAD - h} width={barW - 1} height={h} className={SERIES_FILL[si % 5]} />;
      }),
    );
  }
  return (
    <figure className="flex flex-col gap-1.5">
      <figcaption className="text-xs font-medium">{chart.title}</figcaption>
      <svg viewBox={chart.kind === "pie" ? "0 0 160 160" : `0 0 ${W} ${H}`} className={cn("w-full", chart.kind === "pie" ? "max-h-40" : "max-h-48")} role="img" aria-label={chart.title}>
        {chart.kind !== "pie" && <line x1={PAD} y1={H - PAD} x2={W - PAD} y2={H - PAD} className="stroke-border" strokeWidth="1" />}
        {body}
        {chart.kind !== "pie" && labels.length <= 12 && labels.map((l, i) => (
          <text key={i} x={chart.kind === "line" ? x(i) : PAD + (i + 0.5) * (plotW / Math.max(1, labels.length))} y={H - 8} textAnchor="middle" className="fill-muted-foreground text-[8px]">{l.slice(0, 10)}</text>
        ))}
      </svg>
      <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
        {(chart.kind === "pie" ? labels : series.map((s) => s.name)).slice(0, 10).map((n, i) => (
          <li key={i} className="flex min-w-0 items-center gap-1"><span aria-hidden className={cn("size-2 shrink-0 rounded-full", SERIES_BG[i % 5])} /><span className="truncate">{n}</span></li>
        ))}
      </ul>
    </figure>
  );
}

/** Nodes in layers (by the order the arrows lead), arrows between them. */
export function DiagramView({ diagram }: { diagram: CardDiagram }) {
  const markerId = `arrow-${React.useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const nodes = diagram.nodes.slice(0, 24);
  const ids = new Set(nodes.map((n) => n.id));
  const edges = diagram.edges.filter((e) => ids.has(e.from) && ids.has(e.to)).slice(0, 48);
  const layer = new Map<string, number>();
  nodes.forEach((n) => layer.set(n.id, 0));
  for (let pass = 0; pass < nodes.length; pass++) {
    let moved = false;
    for (const e of edges) {
      const want = (layer.get(e.from) ?? 0) + 1;
      if (want > (layer.get(e.to) ?? 0) && want < nodes.length) { layer.set(e.to, want); moved = true; }
    }
    if (!moved) break;
  }
  const layers: string[][] = [];
  nodes.forEach((n) => { const l = layer.get(n.id) ?? 0; (layers[l] ??= []).push(n.id); });
  const BW = 110, BH = 30, GX = 36, GY = 22;
  const pos = new Map<string, { x: number; y: number }>();
  layers.forEach((col, ci) => (col ?? []).forEach((id, ri) => pos.set(id, { x: 8 + ci * (BW + GX), y: 8 + ri * (BH + GY) })));
  const W = 16 + layers.length * (BW + GX) - GX;
  const H = 16 + Math.max(1, ...layers.map((c) => (c ?? []).length)) * (BH + GY) - GY;
  return (
    <figure className="flex flex-col gap-1.5">
      <figcaption className="text-xs font-medium">{diagram.title}</figcaption>
      <div className="overflow-x-auto">
        <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full min-w-[16rem]" role="img" aria-label={diagram.title}>
          <defs>
            <marker id={markerId} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0 L8 4 L0 8 z" className="fill-muted-foreground" /></marker>
          </defs>
          {edges.map((e, i) => {
            const a = pos.get(e.from)!, b = pos.get(e.to)!;
            const x1 = a.x + BW, y1 = a.y + BH / 2, x2 = b.x, y2 = b.y + BH / 2;
            const back = x2 <= x1;
            return (
              <g key={i}>
                <path d={back ? `M${a.x + BW / 2} ${a.y + BH} L${b.x + BW / 2} ${b.y}` : `M${x1} ${y1} L${x2} ${y2}`} fill="none" strokeWidth="1.2" markerEnd={`url(#${markerId})`} className="stroke-muted-foreground" />
                {e.label && <text x={(x1 + x2) / 2} y={(y1 + y2) / 2 - 3} textAnchor="middle" className="fill-muted-foreground text-[7px]">{e.label.slice(0, 16)}</text>}
              </g>
            );
          })}
          {nodes.map((n) => {
            const p = pos.get(n.id)!;
            return (
              <g key={n.id}>
                <rect x={p.x} y={p.y} width={BW} height={BH} rx="6" className="fill-muted stroke-border" strokeWidth="1" />
                <text x={p.x + BW / 2} y={p.y + BH / 2 + 3} textAnchor="middle" className="fill-foreground text-[9px]">{n.label.slice(0, 18)}</text>
              </g>
            );
          })}
        </svg>
      </div>
    </figure>
  );
}

function FileView({ file }: { file: CardFileInfo }) {
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-xl border p-2.5">
      <div className="flex min-w-0 items-center gap-2">
        <FileText aria-hidden className="text-muted-foreground size-4 shrink-0" />
        <div className="min-w-0">
          <div className="truncate text-sm font-medium">{file.name}</div>
          <div className="text-muted-foreground truncate text-xs">{file.kind.toUpperCase()} · {formatBytes(file.bytes)} · saved in {file.savedAs}</div>
        </div>
      </div>
      {file.preview?.type === "text" && <pre className="bg-muted max-h-48 overflow-auto rounded-md p-2 text-[11px] break-words whitespace-pre-wrap">{file.preview.text}</pre>}
      {file.preview?.type === "table" && (
        <div className="max-h-48 overflow-auto rounded-md border">
          <table className="w-full text-[11px]">
            <tbody>
              {file.preview.rows.slice(0, 30).map((r, i) => (
                <tr key={i} className={cn(i === 0 && "bg-muted font-medium")}>
                  {r.slice(0, 12).map((c, j) => <td key={j} className="max-w-48 truncate border-b px-2 py-1">{c}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function OutputView({ out }: { out: CardOutput }) {
  const [all, setAll] = React.useState(false);
  const lines = all ? out.all : out.tail;
  const more = out.all.length > out.tail.length;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2 text-xs">
        <span className="text-muted-foreground">Exit code</span>
        <Badge variant={out.exitCode === 0 ? "secondary" : "destructive"} className="font-mono">{out.exitCode ?? "none"}</Badge>
      </div>
      <pre className="bg-muted max-h-64 overflow-auto rounded-md p-2 font-mono text-[11px] break-all whitespace-pre-wrap">{lines.length ? lines.join("\n") : "(no output)"}</pre>
      <div className="flex items-center gap-2">
        {more && (
          <Button type="button" variant="ghost" size="sm" className="h-7 self-start text-xs" aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? "Show less" : `Show all (${out.all.length} lines)`}
          </Button>
        )}
        {out.truncated && all && <span className="text-muted-foreground text-xs">Very long output: the start was cut.</span>}
      </div>
    </div>
  );
}

export function ActionCard({
  card,
  canAnswer,
  busy,
  onYes,
  onNo,
  onOpenView,
}: {
  card: ChatCard;
  /** True on the last assistant message: only then are the proposal buttons shown. */
  canAnswer: boolean;
  busy: boolean;
  onYes: () => void;
  onNo: () => void;
  onOpenView?: ((view: string) => void) | undefined;
}) {
  const [stopping, setStopping] = React.useState(false);
  async function stop() {
    if (!card.stoppable) return;
    setStopping(true);
    const r = card.stoppable.kind === "lab" ? await apiPost("/api/qa/lab/stop", {}) : await apiPost("/api/chat/command/stop", { id: card.stoppable.id });
    if (!r.ok) toast.error(r.error || "Could not stop it.");
    setStopping(false);
  }
  const p = card.proposal;
  const showButtons = p && card.status === "proposed" && canAnswer;
  return (
    <Card className="w-full min-w-0 gap-3 py-3 shadow-sm">
      <CardHeader className="px-4 pb-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <StatusIcon status={card.status} />
            <CardTitle className="min-w-0 truncate text-sm">{card.title}</CardTitle>
            {STATUS_LABEL[card.status] && <Badge variant="outline" className="shrink-0 text-[10px]">{STATUS_LABEL[card.status]}</Badge>}
          </div>
          {card.stoppable && card.status === "running" && (
            <Button type="button" size="sm" variant="destructive" className="h-7 px-2.5 text-xs" disabled={stopping} onClick={() => void stop()}>
              <Square className="size-3" />
              Stop
            </Button>
          )}
        </div>
        {card.summary && <p className="text-muted-foreground mt-1 text-sm break-words">{card.summary}</p>}
      </CardHeader>
      <CardContent className="grid min-w-0 gap-3 px-4">
        {p && (
          <div className="flex min-w-0 flex-col gap-1.5 rounded-xl border p-2.5 text-xs">
            <div><span className="font-medium">What will happen: </span>{p.what}</div>
            <div className="break-all"><span className="font-medium">Where: </span>{p.where}</div>
            {p.command && <pre className="bg-muted max-h-48 overflow-auto rounded-md p-2 font-mono text-[11px] break-all whitespace-pre-wrap">{p.command}</pre>}
            {p.diff && <pre className="bg-muted max-h-64 overflow-auto rounded-md p-2 font-mono text-[11px] break-all whitespace-pre-wrap">{p.diff}</pre>}
            {showButtons && (
              <div className="flex flex-wrap gap-2 pt-1">
                <Button type="button" size="sm" disabled={busy} onClick={onYes}>Run it</Button>
                <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onNo}>Not now</Button>
              </div>
            )}
          </div>
        )}
        {card.progress && <Progress {...card.progress} />}
        {card.facts && card.facts.length > 0 && (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {card.facts.slice(0, 12).map((f, i) => (
              <div key={i} className="bg-muted/50 min-w-0 rounded-lg px-3 py-2">
                <div className={cn("truncate text-base font-semibold tabular-nums", f.tone && TONE_TEXT[f.tone])}>{f.value}</div>
                <div className="text-muted-foreground truncate text-xs">{f.label}</div>
              </div>
            ))}
          </div>
        )}
        {card.rows && card.rows.length > 0 && (
          <ul className="flex min-w-0 flex-col gap-1.5">
            {card.rows.slice(0, 40).map((r, i) => (
              <li key={i} className="min-w-0 text-sm">
                <span className={cn("break-words", r.tone && TONE_TEXT[r.tone])}>{r.text}</span>
                {r.detail && <span className="text-muted-foreground block text-xs break-words">{r.detail}</span>}
              </li>
            ))}
          </ul>
        )}
        {card.chart && <ChartView chart={card.chart} />}
        {card.diagram && <DiagramView diagram={card.diagram} />}
        {card.file && <FileView file={card.file} />}
        {card.output && <OutputView out={card.output} />}
        {card.explain && <p className="text-sm break-words">{card.explain}</p>}
        {card.next && card.next.length > 0 && (
          <ul className="text-muted-foreground list-disc pl-5 text-xs">
            {card.next.slice(0, 5).map((n, i) => <li key={i} className="break-words">{n}</li>)}
          </ul>
        )}
        {card.links && card.links.length > 0 && onOpenView && (
          <div className="flex flex-wrap gap-2">
            {card.links.slice(0, 6).map((l, i) => (
              <Button key={i} type="button" size="sm" variant="outline" className="h-7 max-w-full text-xs" onClick={() => onOpenView(l.view)}>
                <span className="truncate">{l.label}</span>
              </Button>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
