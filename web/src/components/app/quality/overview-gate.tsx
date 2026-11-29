// Overview: the gate result with every reason, what was not measured, and the truncation warning.
import { TriangleAlert } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  groupByCheck,
  groupGateReasons,
  notMeasuredItems,
  plainReason,
  STATE_WORD,
  stateOfGate,
  type GateReason,
  type GateReasonResult,
  type QualitySnapshot,
} from "@/lib/code-quality-types";
import { Block, StateBadge, scanTakenText } from "@/components/app/quality/shared";

const GATE_SENTENCE = {
  pass: "Every required check ran and none has an open critical or high finding.",
  fail: "There are open critical or high findings. The gate advises; it does not block a merge.",
  incomplete: "A required check did not run or did not finish, or a severity is unknown, so the gate cannot say pass.",
} as const;

const GROUP_TITLE: Record<GateReasonResult, string> = {
  fail: "Why it failed",
  incomplete: "What is incomplete",
  info: "For information",
  pass: "Checks that passed",
};
const GROUP_ORDER: readonly GateReasonResult[] = ["fail", "incomplete", "info", "pass"];

function ReasonGroup({ result, reasons }: { result: GateReasonResult; reasons: GateReason[] }) {
  return (
    <div className="grid min-w-0 gap-1.5">
      <h3 className="text-sm font-medium">
        {GROUP_TITLE[result]} <Badge variant="outline">{reasons.length}</Badge>
      </h3>
      <ul className="grid gap-2 text-sm">
        {groupByCheck(reasons).map((g) => (
          <li key={g.check} className="grid min-w-0 gap-0.5 border-l-2 pl-3">
            <span className="font-mono text-xs font-medium break-all">{g.check}</span>
            {g.whys.map((why, i) => (
              <span key={i} className="text-muted-foreground break-words">
                {plainReason(why)}
              </span>
            ))}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function GateSection({ snapshot }: { snapshot: QualitySnapshot }) {
  const gate = snapshot.gate;
  const groups = groupGateReasons(gate.reasons);
  const state = stateOfGate(gate.result);
  return (
    <section aria-labelledby="cq-gate-h" className="grid min-w-0 gap-4 rounded-xl border p-4">
      <div className="grid gap-1.5">
        <h2 id="cq-gate-h" className="text-base font-semibold">
          Quality gate
        </h2>
        <div>
          <StateBadge state={state} label={gate.result === "incomplete" ? "Gate Partial (incomplete)" : `Gate ${STATE_WORD[state]}`} />
        </div>
        <p className="text-muted-foreground text-sm">{GATE_SENTENCE[gate.result]}</p>
        <p className="text-muted-foreground text-xs">{scanTakenText(snapshot.createdAt, snapshot.commitSha, snapshot.worktree)}</p>
      </div>

      {snapshot.truncated && (
        <div role="alert" className="grid gap-1 rounded-lg border border-amber-500/60 p-3 text-sm">
          <p className="flex items-center gap-2 font-medium text-amber-700 dark:text-amber-400">
            <TriangleAlert aria-hidden="true" className="size-4 shrink-0" />
            Truncated scan: a limit was reached or some files were not read
          </p>
          {snapshot.reasons.map((r, i) => (
            <p key={i} className="text-muted-foreground break-words">
              {r}
            </p>
          ))}
          {snapshot.limits.slice(0, 10).map((l, i) => (
            <p key={`${l.where}-${i}`} className="text-muted-foreground text-xs break-words">
              {l.where}: {l.field} was cut at its limit of {l.max} (length {l.length}).
            </p>
          ))}
          {snapshot.limits.length > 10 && <p className="text-muted-foreground text-xs">{snapshot.limits.length - 10} more limits are not listed here.</p>}
        </div>
      )}

      <div className="grid gap-4">
        {GROUP_ORDER.filter((k) => groups[k].length > 0).map((k) => (
          <ReasonGroup key={k} result={k} reasons={groups[k]} />
        ))}
        {gate.reasons.length === 0 && <p className="text-muted-foreground text-sm">The engine gave no reasons.</p>}
      </div>
    </section>
  );
}

export function NotMeasuredSection({ snapshot }: { snapshot: QualitySnapshot }) {
  const items = notMeasuredItems(snapshot);
  return (
    <Block id="cq-nm-h" title="What was not fully measured">
      {items.length === 0 ? (
        <p className="text-muted-foreground text-sm">Every section and check in this scan ran to the end.</p>
      ) : (
        <ul className="grid gap-2">
          {items.map((it) => (
            <li key={it.area} className="grid min-w-0 gap-1 rounded-lg border p-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <StateBadge state={it.state} label={it.word} />
                <span className="font-medium break-words">{it.area}</span>
              </div>
              {it.why.map((w, i) => (
                <span key={i} className="text-muted-foreground break-words">
                  {w}
                </span>
              ))}
            </li>
          ))}
        </ul>
      )}
    </Block>
  );
}
