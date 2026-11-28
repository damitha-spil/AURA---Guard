import * as React from "react";
import { AlertTriangle, Check, ChevronDown, CircleSlash, Clock, Hand, Loader2, MousePointerClick, RotateCcw, ShieldAlert, Square, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useAppearance } from "@/lib/appearance";
import { FailureInsight } from "@/components/app/failure-insight";
import { fullQaPictureUrl } from "@/lib/full-qa";
import type { FqAction, FqFailure, FqPhase, FqView } from "@/lib/full-qa";
import { cn } from "@/lib/utils";

/** Long lists show this many rows until the person opens them. */
const COLLAPSED_ROWS = 6;

const VERDICT: Record<string, { label: string; tone: string }> = {
  passed: { label: "Passed", tone: "text-emerald-600 dark:text-emerald-400" },
  failed: { label: "Failed", tone: "text-destructive" },
  incomplete: { label: "Incomplete: some layers did not run", tone: "text-amber-600 dark:text-amber-400" },
  cancelled: { label: "Stopped", tone: "text-muted-foreground" },
  blocked: { label: "Could not start", tone: "text-destructive" },
};

function StatusIcon({ status, running }: { status?: string; running?: boolean }) {
  if (running) return <Loader2 aria-hidden className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none" />;
  if (status === "passed") return <Check aria-hidden className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />;
  if (status === "failed") return <X aria-hidden className="text-destructive size-3.5 shrink-0" />;
  if (status === "flaky") return <AlertTriangle aria-hidden className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />;
  if (status === "skipped" || status === "blocked") return <CircleSlash aria-hidden className="text-muted-foreground size-3.5 shrink-0" />;
  return <Clock aria-hidden className="text-muted-foreground size-3.5 shrink-0" />;
}

function Tile({ label, value, tone }: { label: string; value: number; tone?: string }) {
  return (
    <div className="bg-muted/50 rounded-lg px-3 py-2">
      <div className={cn("text-lg font-semibold tabular-nums", tone)}>{value}</div>
      <div className="text-muted-foreground text-xs">{label}</div>
    </div>
  );
}

/** A list that shows a few rows and the rest on request. */
function Fold<T>({ items, render, label }: { items: T[]; render: (item: T, i: number) => React.ReactNode; label: string }) {
  const [open, setOpen] = React.useState(false);
  const shown = open ? items : items.slice(0, COLLAPSED_ROWS);
  return (
    <div className="flex flex-col gap-1">
      {shown.map(render)}
      {items.length > COLLAPSED_ROWS && (
        <Button type="button" variant="ghost" size="sm" className="self-start" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? "Show less" : `Show all ${items.length} ${label}`}
        </Button>
      )}
    </div>
  );
}

function Section({ title, count, children, defaultOpen = false }: { title: string; count?: number; children: React.ReactNode; defaultOpen?: boolean }) {
  return (
    <Collapsible defaultOpen={defaultOpen} className="border-t pt-2">
      <CollapsibleTrigger className="group flex w-full items-center gap-2 text-left text-sm font-medium">
        <ChevronDown aria-hidden className="size-4 transition-transform group-data-[state=closed]:-rotate-90 motion-reduce:transition-none" />
        {title}
        {count !== undefined && <Badge variant="secondary">{count}</Badge>}
      </CollapsibleTrigger>
      <CollapsibleContent className="pt-2 text-sm">{children}</CollapsibleContent>
    </Collapsible>
  );
}

function ActionRow({ a }: { a: FqAction }) {
  return (
    <div className="flex items-center gap-2 text-xs">
      <StatusIcon status={a.status} />
      <span className="text-muted-foreground w-12 shrink-0">{a.kind}</span>
      <span className="min-w-0 flex-1 truncate" title={a.detail}>{a.target}</span>
      {a.risk && a.risk !== "ordinary" && <Badge variant="outline" className="text-amber-600 dark:text-amber-400">{a.risk}</Badge>}
      {a.force && <Badge variant="outline">forced</Badge>}
      <span className="text-muted-foreground shrink-0 tabular-nums">{a.durationMs} ms</span>
    </div>
  );
}

function FailureRow({ f, runId }: { f: FqFailure; runId: string }) {
  return (
    <Collapsible className="rounded-md border px-3 py-2">
      <CollapsibleTrigger className="group flex w-full items-center gap-2 text-left text-sm">
        <ChevronDown aria-hidden className="size-4 shrink-0 transition-transform group-data-[state=closed]:-rotate-90 motion-reduce:transition-none" />
        <span className="min-w-0 flex-1">{f.title}</span>
        <Badge variant={f.severity === "high" ? "destructive" : "secondary"}>{f.severity}</Badge>
        {f.forceOnly && <Badge variant="outline">reached only by force</Badge>}
        {f.confirmedBy && <Badge variant="outline">{f.confirmedBy}</Badge>}
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-2 pt-2 text-sm">
        {/* Loaded when the row is opened. The saved run is needed, so not while it is still running. */}
        {runId && <FailureInsight runId={runId} failureId={f.id} />}
        <div><span className="text-muted-foreground">Expected: </span>{f.expected}</div>
        <div><span className="text-muted-foreground">Actual: </span>{f.actual}</div>
        {f.reproSteps && f.reproSteps.length > 0 && (
          <ol className="text-muted-foreground list-decimal pl-5 text-xs">{f.reproSteps.map((s, i) => <li key={i}>{s}</li>)}</ol>
        )}
        {f.seed !== undefined && <div className="text-muted-foreground text-xs">Random walk seed {f.seed}: the same seed repeats the walk.</div>}
        {f.screenshot && (
          <img src={fullQaPictureUrl(f.screenshot)} alt={`Screenshot for: ${f.title}`} loading="lazy" className="max-h-56 rounded-md border object-contain" />
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}

function PhaseRow({ plan, phase, running }: { plan: { id: string; title: string }; phase: FqPhase | undefined; running: boolean }) {
  return (
    <li className="flex items-start gap-2 text-sm">
      <span className="mt-0.5"><StatusIcon status={phase?.status} running={running} /></span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className={cn(!phase && !running && "text-muted-foreground")}>{plan.title}</span>
          {phase && (phase.counts.passed + phase.counts.failed > 0) && (
            <span className="text-muted-foreground text-xs tabular-nums">{phase.counts.passed} passed, {phase.counts.failed} failed</span>
          )}
          {phase?.status === "skipped" && <Badge variant="outline">skipped</Badge>}
          {phase?.status === "blocked" && <Badge variant="outline">blocked</Badge>}
        </div>
        {phase?.reason && <p className="text-muted-foreground text-xs break-words">{phase.reason}</p>}
        {phase?.notes?.map((n, i) => <p key={i} className="text-muted-foreground text-xs break-words">{n}</p>)}
      </div>
      {phase && <span className="text-muted-foreground shrink-0 text-xs tabular-nums">{(phase.durationMs / 1000).toFixed(1)} s</span>}
    </li>
  );
}

export function FullQaCard({ view, running, onStop, onRerun }: { view: FqView; running: boolean; onStop?: () => void; onRerun?: (app: string) => void }) {
  const calm = useAppearance().reduceMotion;
  const r = view.result;
  const done = view.phases.length;
  const total = Math.max(view.plan.length, done, 1);
  const totals = r?.totals ?? view.phases.reduce((t, p) => ({ passed: t.passed + p.counts.passed, failed: t.failed + p.counts.failed, skipped: t.skipped + p.counts.skipped, blocked: t.blocked + p.counts.blocked }), { passed: 0, failed: 0, skipped: 0, blocked: 0 });
  const last = view.actions[view.actions.length - 1];
  const verdict = r ? VERDICT[r.verdict] ?? { label: r.verdict, tone: "" } : null;
  const blockedByPlan = view.plan.filter((p) => !view.phases.some((x) => x.id === p.id));

  return (
    <Card className="w-full max-w-3xl" aria-label={`Full QA of ${view.app}`}>
      <CardHeader className="gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle className="text-base">Full QA of {view.app || "the app"}</CardTitle>
          {verdict ? <span className={cn("text-sm font-medium", verdict.tone)}>{verdict.label}</span> : <span className="text-muted-foreground text-sm" role="status">Running</span>}
          <div className="ml-auto flex gap-2">
            {running && onStop && <Button type="button" size="sm" variant="destructive" onClick={onStop}><Square aria-hidden className="size-3.5" />Stop</Button>}
            {!running && onRerun && <Button type="button" size="sm" variant="outline" onClick={() => onRerun(view.app)}><RotateCcw aria-hidden className="size-3.5" />Run again</Button>}
          </div>
        </div>
        {running && view.waiting && (
          <div role="alert" className="border-primary bg-primary/10 rounded-md border px-3 py-2 text-sm font-medium">{view.waiting}</div>
        )}
        {view.notice && (
          <div role="note" className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs">
            <ShieldAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <span>{view.notice}</span>
          </div>
        )}
        <div className="flex gap-1" role="progressbar" aria-label="Layers finished" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}>
          {Array.from({ length: total }, (_, i) => (
            <span key={i} className={cn("h-1.5 flex-1 rounded-full", i < done ? "bg-primary" : i === done && running ? cn("bg-primary/50", !calm && "animate-pulse motion-reduce:animate-none") : "bg-muted")} />
          ))}
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Tile label="Passed" value={totals.passed} tone="text-emerald-600 dark:text-emerald-400" />
          <Tile label="Failed" value={totals.failed} tone={totals.failed ? "text-destructive" : undefined} />
          <Tile label="Skipped" value={totals.skipped} />
          <Tile label="Blocked" value={totals.blocked} />
        </div>

        {running && last && (
          <div className="bg-muted/40 flex items-center gap-2 rounded-md px-3 py-2 text-sm" aria-live="polite">
            <MousePointerClick aria-hidden className="size-4 shrink-0" />
            <span className="min-w-0 flex-1 truncate">{last.kind} {last.target}</span>
            <span className="text-muted-foreground text-xs tabular-nums">{last.durationMs} ms</span>
          </div>
        )}

        <ol className="flex flex-col gap-2">
          {view.plan.map((p) => <PhaseRow key={p.id} plan={p} phase={view.phases.find((x) => x.id === p.id)} running={view.running === p.id} />)}
        </ol>
        {!running && blockedByPlan.length > 0 && <p className="text-muted-foreground text-xs">{blockedByPlan.length} layer(s) never started.</p>}

        {view.failures.length > 0 && (
          <Section title="Failures" count={view.failures.length} defaultOpen>
            <Fold items={view.failures} label="failures" render={(f) => <FailureRow key={f.id} f={f} runId={running ? "" : view.runId} />} />
          </Section>
        )}

        {view.routes.length > 0 && (
          <Section title="Coverage by route" count={view.routes.length}>
            {r && <p className="text-muted-foreground mb-2 text-xs">Found {r.coverage.found} controls, used {r.coverage.clicked}, not reached {r.coverage.notReached}.</p>}
            <Fold items={view.routes} label="routes" render={(c) => (
              <div key={c.route} className="flex flex-col gap-0.5 border-b py-1 last:border-0">
                <div className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate font-medium">{c.route || "(first screen)"}</span>
                  <span className="text-muted-foreground text-xs tabular-nums">{c.clicked}/{c.found} used</span>
                  {c.failures > 0 && <Badge variant="destructive">{c.failures}</Badge>}
                  {Object.entries(c.overflow).filter(([, o]) => o).map(([w]) => <Badge key={w} variant="outline">overflow {w}px</Badge>)}
                </div>
                {c.notReached.slice(0, 3).map((n, i) => <span key={i} className="text-muted-foreground text-xs">Not reached: {n.label} ({n.reason})</span>)}
              </div>
            )} />
          </Section>
        )}

        {r && r.hidden.length > 0 && (
          <Section title="Hidden controls" count={r.hidden.length}>
            <Fold items={r.hidden} label="hidden controls" render={(h, i) => (
              <div key={i} className="flex items-center gap-2 text-xs">
                <span className="min-w-0 flex-1 truncate">{h.label} <span className="text-muted-foreground">on {h.route}</span></span>
                <Badge variant="outline">{h.outcome === "revealed" ? `revealed${h.via ? ` by ${h.via}` : ""}` : h.outcome === "force-only" ? "force only" : "not reached"}</Badge>
              </div>
            )} />
          </Section>
        )}

        {r && r.a11y.length > 0 && (
          <Section title="Accessibility" count={r.a11y.length}>
            <Fold items={r.a11y} label="findings" render={(a, i) => <div key={i} className="text-xs"><Badge variant="outline">{a.impact}</Badge> {a.rule} on {a.route || "the first screen"}: {a.detail}</div>} />
          </Section>
        )}

        {r && r.security.length > 0 && (
          <Section title="Security and code quality" count={r.security.length}>
            <Fold items={r.security} label="findings" render={(s, i) => <div key={i} className="text-xs"><Badge variant="outline">{s.tool}</Badge> {s.detail}</div>} />
          </Section>
        )}

        {r && r.riskyClicks.length > 0 && (
          <Section title="Risky clicks that were made" count={r.riskyClicks.length}>
            <p className="text-muted-foreground mb-2 flex items-center gap-1 text-xs"><Hand aria-hidden className="size-3.5" />Check these in the app: they may have changed data or sent something.</p>
            <Fold items={r.riskyClicks} label="risky clicks" render={(c, i) => <div key={i} className="text-xs">{c.label} <span className="text-muted-foreground">on {c.route || "first screen"}: {c.risk}{c.reason ? `, ${c.reason}` : ""} ({c.via})</span></div>} />
          </Section>
        )}

        {r && r.flaky.length > 0 && (
          <Section title="Flaky (failed, then passed on retry)" count={r.flaky.length}>
            <Fold items={r.flaky} label="flaky actions" render={(f, i) => <div key={i} className="text-xs">{f}</div>} />
          </Section>
        )}

        {view.actions.length > 0 && (
          <Section title="Every action" count={view.actions.length + (r?.actionsDropped ?? 0)}>
            <Fold items={[...view.actions].reverse()} label="actions" render={(a) => <ActionRow key={a.seq} a={a} />} />
          </Section>
        )}

        {r && r.readiness.length > 0 && (
          <Section title="Tool readiness" count={r.readiness.filter((t) => t.status !== "installed").length}>
            <div className="flex flex-col gap-1">
              {r.readiness.map((t) => (
                <div key={t.id} className="text-xs">
                  <span className="font-medium">{t.label}</span>: {t.status === "installed" ? "installed" : t.status === "missing" ? "missing" : "not set up"}
                  <span className="text-muted-foreground"> ({t.usedFor})</span>
                  {t.howToEnable && <p className="text-muted-foreground break-words">{t.howToEnable}</p>}
                </div>
              ))}
            </div>
          </Section>
        )}
        {r && <p className="text-muted-foreground text-xs">Run {r.runId}, {(r.durationMs / 1000).toFixed(0)} s. The full report is saved on this computer under data/qa/full.</p>}
      </CardContent>
    </Card>
  );
}
