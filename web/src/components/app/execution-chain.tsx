import * as React from "react";
import { Bot, Check, ChevronDown, Cpu, Database, Loader2, Wrench, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Switch } from "@/components/ui/switch";
import { friendlyStep, onTechnicalChange, readTechnical, writeTechnical } from "@/lib/step-labels";
import { cn } from "@/lib/utils";

export interface ChainStep {
  id?: string;
  label: string;
  status: string;
}

interface ParsedNode {
  kind: "context" | "tool" | "reasoning" | "agent" | "step";
  title: string;
  target?: string;
  duration?: string;
}

function parseStepLabel(raw: string): ParsedNode {
  const s = raw.trim();

  if (/^step:/i.test(s)) {
    const body = s.replace(/^step:\s*/i, "");
    const durMatch = /\banswered in ([0-9.]+ ?s)\s*$/i.exec(body);
    const cleaned = durMatch ? body.slice(0, durMatch.index).trim() : body;
    return {
      kind: "reasoning",
      title: cleaned.replace(/^asking\s+/i, "Thinking with "),
      ...(durMatch ? { duration: durMatch[1]! } : {}),
    };
  }

  const toolMatch = /^([a-z][a-z0-9_]{2,32}):\s*(.+)$/i.exec(s);
  if (toolMatch) {
    const tool = toolMatch[1]!;
    const arg = toolMatch[2]!.trim();
    if (/^\d+\s+sources?$/i.test(tool) || tool === "sources") {
      return { kind: "context", title: s };
    }
    if (tool === "run_agent") {
      return { kind: "agent", title: "Sub-agent", target: arg };
    }
    return { kind: "tool", title: tool, target: arg };
  }

  if (/source|search|index|vault|commit/i.test(s)) {
    return { kind: "context", title: s };
  }

  return { kind: "step", title: s };
}

function NodeIcon({ kind, status }: { kind: ParsedNode["kind"]; status: string }) {
  if (status === "running" || status === "pending") {
    return <Loader2 className="text-foreground/70 size-3 shrink-0 animate-spin" />;
  }
  if (status === "error" || status === "failed" || status === "blocked") {
    return <X className="text-destructive size-3 shrink-0" />;
  }
  switch (kind) {
    case "context":
      return <Database className="text-muted-foreground size-3 shrink-0" />;
    case "tool":
      return <Wrench className="text-muted-foreground size-3 shrink-0" />;
    case "reasoning":
      return <Cpu className="text-muted-foreground size-3 shrink-0" />;
    case "agent":
      return <Bot className="text-muted-foreground size-3 shrink-0" />;
    default:
      return <Check className="text-muted-foreground size-3 shrink-0" />;
  }
}

function ChainNodeList({ steps, technical }: { steps: ChainStep[]; technical: boolean }) {
  return (
    <ol className="border-border/70 relative ml-1.5 space-y-1.5 border-l pl-3.5" aria-label="Execution steps">
      {steps.map((st, idx) => {
        const raw = parseStepLabel(st.label);
        const parsed: ParsedNode = technical ? raw : { kind: raw.kind, title: friendlyStep(st.label), ...(raw.duration ? { duration: raw.duration } : {}) };
        const running = st.status === "running" || st.status === "pending";
        const failed = st.status === "error" || st.status === "failed" || st.status === "blocked";
        return (
          <li
            key={st.id ?? `${idx}-${st.label}`}
            className="relative flex items-baseline justify-between gap-3 py-0.5 text-xs"
          >
            <span
              aria-hidden="true"
              className={cn(
                "bg-background absolute top-1.5 -left-[18px] size-2 rounded-full border",
                running
                  ? "border-foreground bg-foreground animate-pulse"
                  : failed
                    ? "border-destructive bg-destructive"
                    : "border-muted-foreground/50 bg-muted-foreground/40",
              )}
            />

            <div className="flex min-w-0 flex-1 items-center gap-1.5">
              <NodeIcon kind={parsed.kind} status={st.status} />
              <span className={cn("truncate", running ? "text-foreground font-medium" : "text-muted-foreground")}>
                {parsed.title}
              </span>
              {parsed.target && (
                <code className="text-foreground/75 bg-muted/60 max-w-[260px] truncate rounded px-1 py-0.2 font-mono text-[11px]">
                  {parsed.target}
                </code>
              )}
            </div>

            <span className="text-muted-foreground shrink-0 font-mono text-[11px]">
              {parsed.duration ?? (running ? "running" : failed ? st.status : "")}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** Minimalist, structured execution chain for multi-step tool and reasoning work. */
export function ExecutionChain({
  steps,
  secs,
  pending,
}: {
  steps: ChainStep[];
  secs: number;
  pending?: boolean;
}) {
  const [open, setOpen] = React.useState(Boolean(pending));
  React.useEffect(() => {
    if (pending) setOpen(true);
  }, [pending]);
  const technical = React.useSyncExternalStore(onTechnicalChange, readTechnical);
  const toggle = (
    <label className="text-muted-foreground flex items-center justify-end gap-2 text-[11px]">
      Technical details
      <Switch checked={technical} onCheckedChange={writeTechnical} />
    </label>
  );

  if (!steps.length) return null;

  const doneCount = steps.filter((s) => s.status === "done" || s.status === "ok").length;

  if (pending) {
    return (
      <div className="border-border/60 bg-muted/20 space-y-2 rounded-xl border px-3 py-2.5" aria-live="polite">
        <div className="text-muted-foreground flex items-center justify-between text-xs">
          <span className="flex items-center gap-1.5 font-medium text-foreground/85">
            <Loader2 className="size-3 animate-spin" />
            Working…
          </span>
          <span className="font-mono text-[11px]">
            {doneCount}/{steps.length}
          </span>
        </div>
        <ChainNodeList steps={steps} technical={technical} />
        {toggle}
      </div>
    );
  }

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="w-full">
      <CollapsibleTrigger asChild>
        <Button type="button" variant="ghost" size="sm" className="text-muted-foreground hover:text-foreground -ml-2 h-7 px-2 text-xs font-normal">
          <ChevronDown className={cn("size-3.5 transition-transform", open && "rotate-180")} />
          <span>
            Worked for {secs}s · {steps.length} step{steps.length === 1 ? "" : "s"}
          </span>
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-2 pt-1.5 pl-1">
        <ChainNodeList steps={steps} technical={technical} />
        {toggle}
      </CollapsibleContent>
    </Collapsible>
  );
}
