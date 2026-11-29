// Trend across saved snapshots of one branch. Each bar is a saved value; no points are invented.
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { STATE_WORD, trendCountText, trendPoints, type SnapshotSummary } from "@/lib/code-quality-types";
import { PartialMark, StateBadge } from "@/components/app/quality/shared";
import { useAppearance } from "@/lib/appearance";

// The shared chart wrapper makes no colour variables (the page's security policy allows no style tags), so the
// bar takes the theme colour directly.
const config = {
  openFindings: { label: "Open findings" },
} satisfies ChartConfig;
const BAR_COLOR = "var(--chart-1)";

/** Snapshots listed under the chart, newest first. The engine keeps 30 per branch, all of which are charted. */
const LISTED_MAX = 10;

export function TrendChart({ snapshots }: { snapshots: SnapshotSummary[] }) {
  const calm = useAppearance().reduceMotion;
  const points = trendPoints(snapshots);
  if (points.length === 0) {
    return <p className="text-muted-foreground text-sm">No saved snapshots for this branch yet, so there is no trend. Each scan adds one point.</p>;
  }
  const newest = [...points].reverse().slice(0, LISTED_MAX);
  return (
    <div className="grid min-w-0 gap-3">
      <p className="text-muted-foreground text-sm">
        {points.length} saved snapshot{points.length === 1 ? "" : "s"}. Bars show the open findings saved with each one, oldest first. A scan that did not
        run every check can record fewer findings, so bars are not always comparable.
      </p>
      <ChartContainer config={config} className="h-48 w-full" aria-label="Open findings in each saved snapshot">
        <BarChart data={points.map((p) => ({ when: p.label, openFindings: p.openFindings }))}>
          <CartesianGrid vertical={false} />
          <XAxis dataKey="when" tickLine={false} axisLine={false} minTickGap={24} />
          <YAxis allowDecimals={false} width={32} tickLine={false} axisLine={false} />
          <ChartTooltip content={<ChartTooltipContent />} />
          <Bar isAnimationActive={calm ? false : "auto"} dataKey="openFindings" fill={BAR_COLOR} radius={[6, 6, 0, 0]} maxBarSize={48} />
        </BarChart>
      </ChartContainer>
      <ul className="grid gap-1.5 text-sm" aria-label="Saved snapshots, newest first">
        {newest.map((p) => (
          <li key={p.id} className="flex flex-wrap items-center gap-2">
            <span className="tabular-nums">{p.label}</span>
            <span className="text-muted-foreground font-mono text-xs">{p.commitSha && !p.worktree ? p.commitSha.slice(0, 10) : "working changes"}</span>
            <StateBadge state={p.gate} label={`Gate ${STATE_WORD[p.gate]}`} />
            <span className="text-muted-foreground tabular-nums">{trendCountText(p)}</span>
            {p.truncated && <PartialMark why="truncated scan" />}
          </li>
        ))}
      </ul>
      {points.length > LISTED_MAX && <p className="text-muted-foreground text-xs">The list shows the newest {LISTED_MAX}.</p>}
    </div>
  );
}
