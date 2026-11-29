import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  HelpCircle,
  Loader2,
  MessageSquareWarning,
  ShieldAlert,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { apiPost } from "@/lib/api";
import { useDiffPrefs } from "@/lib/diff-prefs";
import {
  ago,
  isPullLarge,
  isPullStale,
  pullKey,
  safeUrl,
  type ChecksState,
  type ConflictState,
  type PrSignals,
  type Pull,
  type PullSource,
  type ReviewState,
} from "@/lib/pulls";

// The engine opens the link: the desktop window ignores window.open.
export async function openExternal(url: string) {
  const r = await apiPost("/api/open-external", { url });
  if (!r.ok) toast.error(r.error || "Could not open the link. Copy it instead.");
}

export function StateIcon({ pull }: { pull: Pull }) {
  const [Icon, label, colour] =
    pull.state === "merged"
      ? [GitMerge, "Merged", "text-primary"]
      : pull.state === "closed"
        ? [GitPullRequestClosed, "Closed", "text-destructive"]
        : pull.draft
          ? [GitPullRequestDraft, "Draft", "text-muted-foreground"]
          : [GitPullRequest, "Open", "text-primary"];
  return (
    <span role="img" aria-label={label} title={label} className="mt-0.5 shrink-0">
      <Icon className={`size-4 ${colour}`} />
    </span>
  );
}

export function ConflictBadge({ state }: { state: ConflictState }) {
  if (state === "conflicts") {
    return (
      <Badge variant="destructive" className="gap-1 text-[11px]">
        <ShieldAlert className="size-3" aria-hidden="true" />
        Conflicts
      </Badge>
    );
  }
  if (state === "clean") {
    return (
      <Badge variant="secondary" className="gap-1 border border-emerald-500/30 bg-emerald-500/10 text-[11px] text-emerald-500">
        <CheckCircle2 className="size-3" aria-hidden="true" />
        No conflicts
      </Badge>
    );
  }
  if (state === "computing") {
    return (
      <Badge variant="secondary" className="gap-1 border border-amber-500/30 bg-amber-500/10 text-[11px] text-amber-500">
        <Loader2 className="size-3 animate-spin" aria-hidden="true" />
        Checking merge
      </Badge>
    );
  }
  return (
    <Badge variant="outline" className="gap-1 text-[11px] text-muted-foreground">
      <HelpCircle className="size-3" aria-hidden="true" />
      Conflicts unknown
    </Badge>
  );
}

export function ChecksBadge({ state }: { state: ChecksState }) {
  if (state === "failing") {
    return (
      <Badge variant="destructive" className="gap-1 text-[11px]">
        <XCircle className="size-3" aria-hidden="true" />
        Checks failing
      </Badge>
    );
  }
  if (state === "passing") {
    return (
      <Badge variant="secondary" className="gap-1 border border-emerald-500/30 bg-emerald-500/10 text-[11px] text-emerald-500">
        <CheckCircle2 className="size-3" aria-hidden="true" />
        Checks passing
      </Badge>
    );
  }
  if (state === "pending") {
    return (
      <Badge variant="secondary" className="gap-1 border border-amber-500/30 bg-amber-500/10 text-[11px] text-amber-500">
        <Clock className="size-3" aria-hidden="true" />
        Checks pending
      </Badge>
    );
  }
  if (state === "none") {
    return (
      <Badge variant="outline" className="text-[11px] text-muted-foreground">
        No checks
      </Badge>
    );
  }
  return (
    <Badge variant="outline" className="gap-1 text-[11px] text-muted-foreground">
      <HelpCircle className="size-3" aria-hidden="true" />
      Checks unknown
    </Badge>
  );
}

export function ReviewBadge({ state }: { state: ReviewState }) {
  if (state === "changes-requested") {
    return (
      <Badge variant="secondary" className="gap-1 border border-rose-500/30 bg-rose-500/10 text-[11px] text-rose-500">
        <MessageSquareWarning className="size-3" aria-hidden="true" />
        Changes requested
      </Badge>
    );
  }
  if (state === "approved") {
    return (
      <Badge variant="secondary" className="gap-1 border border-emerald-500/30 bg-emerald-500/10 text-[11px] text-emerald-500">
        <CheckCircle2 className="size-3" aria-hidden="true" />
        Approved
      </Badge>
    );
  }
  if (state === "waiting") {
    return (
      <Badge variant="outline" className="gap-1 text-[11px] text-muted-foreground">
        <Clock className="size-3" aria-hidden="true" />
        Waiting review
      </Badge>
    );
  }
  return (
    <Badge variant="outline" className="text-[11px] text-muted-foreground">
      Review unknown
    </Badge>
  );
}

export function SourceErrors({ sources }: { sources: PullSource[] }) {
  return (
    <ul className="grid gap-1">
      {sources.map((s) => (
        <li key={s.repoId} className="break-words">
          <span className="font-medium">{s.repoId}:</span> {s.error || "Could not read this repository."}
        </li>
      ))}
    </ul>
  );
}

export function PullList({
  pulls,
  signalsByKey,
  loadingSignals,
  onShow,
}: {
  pulls: Pull[];
  signalsByKey?: Record<string, PrSignals>;
  loadingSignals?: ReadonlySet<string>;
  onShow: (p: Pull) => void;
}) {
  const { openPullsInApp } = useDiffPrefs();
  // Without a safe link there is nothing to open outside, so the details open here instead.
  const show = (p: Pull) => {
    const url = safeUrl(p.url);
    if (!openPullsInApp && url) void openExternal(url);
    else onShow(p);
  };

  return (
    <ul className="divide-y overflow-hidden rounded-2xl border">
      {pulls.map((p) => {
        const key = pullKey(p);
        const sig = signalsByKey?.[key];
        const loadingSig = loadingSignals?.has(key) ?? false;
        const stale = isPullStale(p, sig);
        const large = isPullLarge(sig);
        const lastIso = sig?.lastUpdate ?? p.updatedAt ?? p.createdAt;
        const needsAttention = Boolean(
          sig && (sig.problems.length > 0 || sig.conflict === "conflicts" || sig.checks === "failing" || sig.review === "changes-requested"),
        );

        return (
          <li key={`${p.repoId}/${p.id}`}>
            <button
              type="button"
              onClick={() => show(p)}
              className="hover:bg-muted/70 focus-visible:ring-ring/50 flex w-full items-start gap-3 p-3.5 text-left transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-inset"
            >
              <StateIcon pull={p} />
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-1.5">
                  <span className="min-w-0 text-sm font-medium break-words">{p.title}</span>
                  {p.draft && <Badge variant="secondary">Draft</Badge>}
                  {needsAttention && (
                    <Badge variant="secondary" className="gap-1 border border-amber-500/40 bg-amber-500/15 text-[11px] text-amber-500">
                      <AlertTriangle className="size-3" aria-hidden="true" />
                      Needs attention
                    </Badge>
                  )}
                  {p.labels.map((l) => (
                    <Badge key={l} variant="outline" className="text-[11px]">
                      {l}
                    </Badge>
                  ))}
                </span>
                <span className="text-muted-foreground mt-1 block text-xs break-words">
                  {p.repoId} #{p.number} · {p.author} · {p.sourceBranch} → {p.targetBranch} · created {ago(p.createdAt)}
                </span>
                {(sig || loadingSig || stale) && (
                  <span className="mt-2 flex flex-wrap items-center gap-1.5">
                    {sig ? (
                      <>
                        <ConflictBadge state={sig.conflict} />
                        <ChecksBadge state={sig.checks} />
                        <ReviewBadge state={sig.review} />
                        {sig.size && (
                          <Badge variant="outline" className="font-mono text-[11px] tabular-nums">
                            {sig.size.files} file{sig.size.files === 1 ? "" : "s"}
                            {sig.size.additions !== null && sig.size.deletions !== null
                              ? ` (+${sig.size.additions}/-${sig.size.deletions})`
                              : ""}
                          </Badge>
                        )}
                      </>
                    ) : loadingSig ? (
                      <Badge variant="outline" className="gap-1 text-[11px] text-muted-foreground">
                        <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                        Checking conflicts & status...
                      </Badge>
                    ) : null}
                    {large && (
                      <Badge variant="secondary" className="text-[11px]">
                        Large PR
                      </Badge>
                    )}
                    {stale && (
                      <Badge variant="secondary" className="border border-amber-500/30 bg-amber-500/10 text-[11px] text-amber-500">
                        Stale
                      </Badge>
                    )}
                  </span>
                )}
              </span>
              <span className="text-muted-foreground shrink-0 text-right text-xs">
                <span className="block">{sig?.lastUpdate || p.updatedAt ? `updated ${ago(lastIso)}` : `created ${ago(p.createdAt)}`}</span>
                <span className="text-muted-foreground/80 mt-0.5 block text-[11px] capitalize">{p.state}</span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
