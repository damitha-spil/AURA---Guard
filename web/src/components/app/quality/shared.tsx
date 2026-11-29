// Small pieces shared by the Code Quality sub-pages: the four state badges, load problems and the partial marker.
import * as React from "react";
import { CircleCheck, CircleMinus, CircleX, LoaderCircle, TriangleAlert, type LucideIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { STATE_WORD, stateOfStatus, statusWord, timeText, type Loaded, type QualityState } from "@/lib/code-quality-types";
import { cn } from "@/lib/utils";

// Each state has its own icon, its own word and its own colour. Not measured is never green.
const STATE_META: Record<QualityState, { icon: LucideIcon; className: string }> = {
  passed: { icon: CircleCheck, className: "border-emerald-500/40 text-emerald-700 dark:text-emerald-400" },
  failed: { icon: CircleX, className: "border-destructive/50 text-destructive" },
  partial: { icon: TriangleAlert, className: "border-amber-500/60 text-amber-700 dark:text-amber-400" },
  not_measured: { icon: CircleMinus, className: "border-dashed text-muted-foreground" },
};

export function StateBadge({ state, label }: { state: QualityState; label?: string }) {
  const meta = STATE_META[state];
  const Icon = meta.icon;
  return (
    <Badge variant="outline" className={cn("h-auto max-w-full gap-1 text-left whitespace-normal", meta.className)}>
      <Icon aria-hidden="true" className="size-3.5" />
      <span>{label ?? STATE_WORD[state]}</span>
    </Badge>
  );
}

/** The badge for a section, check or scan step. A check that ran says "Measured", which does not judge it. */
export function StatusBadge({ status }: { status: string }) {
  return <StateBadge state={stateOfStatus(status)} label={statusWord(status)} />;
}

/** Marks a figure as partial: it covers less than the whole. */
export function PartialMark({ why = "covers only part of the code" }: { why?: string }) {
  return <StateBadge state="partial" label={`Partial: ${why}`} />;
}

/** Marks a figure that comes from REO's small lexer, not a compiler. */
export function Approx() {
  return <Badge variant="outline" className="text-[10px]">approximate</Badge>;
}

/** A section with a heading that screen readers can jump to. */
export function Block({ id, title, badges, children }: { id: string; title: string; badges?: React.ReactNode; children: React.ReactNode }) {
  return (
    // One column that may shrink, so a wide table scrolls inside itself instead of widening the page.
    <section aria-labelledby={id} className="grid min-w-0 grid-cols-1 gap-3">
      <h2 id={id} className="flex flex-wrap items-center gap-2 text-base font-semibold">
        {title}
        {badges}
      </h2>
      {children}
    </section>
  );
}

export function Busy({ text }: { text: string }) {
  return (
    <p role="status" className="text-muted-foreground flex items-center gap-2 text-sm">
      <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
      <span>{text}</span>
    </p>
  );
}

export function LoadingBlock({ label }: { label: string }) {
  return (
    <div className="grid gap-2" aria-busy="true">
      <span className="sr-only">{label}</span>
      <Skeleton className="h-8 w-1/3" />
      <Skeleton className="h-24 w-full" />
    </div>
  );
}

/**
 * A notice for a value that could not be shown. The damaged-store case says the file was kept as it is,
 * because that is what the engine does; nothing is repaired or deleted on a read.
 */
export function LoadProblem({ state, what }: { state: Loaded<unknown>; what: string }) {
  if (state.kind === "loading") return <LoadingBlock label={`Loading ${what}`} />;
  if (state.kind === "ready") return null;
  if (state.kind === "empty") {
    return (
      <div className="rounded-xl border border-dashed p-4 text-sm">
        <p className="font-medium">Not scanned yet</p>
        <p className="text-muted-foreground mt-1">{state.message} Use Scan now on the Overview tab to measure it.</p>
      </div>
    );
  }
  return (
    <div role="alert" className="border-destructive/50 rounded-xl border p-4 text-sm">
      <p className="text-destructive font-medium">{state.damaged ? "The saved quality store is damaged" : `${what} could not be loaded`}</p>
      <p className="text-muted-foreground mt-1">{state.message}</p>
      {state.damaged && (
        <p className="text-muted-foreground mt-1">
          The file was kept as it is. Nothing was deleted or repaired. Check the data folder, then reload.
        </p>
      )}
    </div>
  );
}

/** One figure. A null value reads "Not measured"; a partial one is marked. */
export function Figure({ label, value, partial, approximate }: { label: string; value: React.ReactNode | null; partial?: string | false; approximate?: boolean }) {
  const measured = value !== null && value !== "Not measured";
  return (
    <div className="grid min-w-0 content-start gap-1 rounded-lg border p-3">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="text-lg font-semibold tabular-nums">{measured ? value : <StateBadge state="not_measured" />}</dd>
      {measured && partial && (
        <dd>
          <PartialMark why={partial} />
        </dd>
      )}
      {measured && approximate && (
        <dd>
          <Approx />
        </dd>
      )}
    </div>
  );
}

/** A plain sentence about when and where a scan was taken. */
export function scanTakenText(createdAt: string, commitSha: string | null, worktree: boolean): string {
  const when = timeText(createdAt);
  if (worktree || !commitSha) return `Taken ${when} from the working changes (not a commit).`;
  return `Taken ${when} at commit ${commitSha.slice(0, 10)}.`;
}
