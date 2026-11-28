// What a Full QA failure means: plain words, likely causes, where to look in the code, next steps,
// and the AI's opinion when the owner asks for it. All text is plain React text.
import * as React from "react";
import { Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { apiGet, apiPost } from "@/lib/api";

interface Insight {
  summary: string;
  whatItMeans: string;
  assessment: "likely-real" | "needs-checking" | "likely-test-artifact";
  assessmentWhy: string;
  causes: string[];
  nextSteps: string[];
  locations: { file: string; line: number; why: string; snippet: string }[];
  notes: string[];
}

const VERDICT = {
  "likely-real": "Likely a real bug",
  "needs-checking": "Needs checking",
  "likely-test-artifact": "Probably not an app bug",
} as const;

function Part({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="grid gap-1">
      <h4 className="text-xs font-semibold uppercase tracking-wide">{title}</h4>
      {children}
    </section>
  );
}

export function FailureInsight({ runId, failureId }: { runId: string; failureId: string }) {
  const base = `/api/qa/full/${encodeURIComponent(runId)}/failures/${encodeURIComponent(failureId)}`;
  const [insight, setInsight] = React.useState<Insight | null>(null);
  const [error, setError] = React.useState("");
  const [ai, setAi] = React.useState("");
  const [asking, setAsking] = React.useState(false);

  React.useEffect(() => {
    let off = false;
    apiGet<{ insight: Insight }>(base).then((r) => {
      if (off) return;
      if (r.ok && r.data.insight) setInsight(r.data.insight);
      else setError(r.error || "No explanation is available for this failure.");
    });
    return () => {
      off = true;
    };
  }, [base]);

  const ask = async () => {
    setAsking(true);
    const r = await apiPost<{ answer?: string }>(`${base}/ai`, {});
    setAsking(false);
    setAi(r.ok && r.data.answer ? r.data.answer : `The AI could not answer: ${r.error || "no reply"}`);
  };

  if (error) return <p className="text-muted-foreground text-xs">{error}</p>;
  if (!insight) return <Skeleton className="h-24 w-full" />;
  return (
    <div className="bg-muted/30 grid gap-3 rounded-md border p-3 text-sm">
      <div className="grid gap-1">
        <p className="font-medium">{insight.summary}</p>
        <p className="text-muted-foreground">{insight.whatItMeans}</p>
      </div>
      <p>
        <Badge variant={insight.assessment === "likely-real" ? "destructive" : "secondary"}>{VERDICT[insight.assessment]}</Badge>{" "}
        <span className="text-muted-foreground">{insight.assessmentWhy}</span>
      </p>
      {insight.causes.length > 0 && (
        <Part title="Possible causes">
          <ul className="list-disc pl-5">{insight.causes.map((c) => <li key={c}>{c}</li>)}</ul>
        </Part>
      )}
      <Part title="Where it might be">
        {insight.locations.map((l) => (
          <details key={`${l.file}:${l.line}`} className="rounded border px-2 py-1">
            <summary className="cursor-pointer break-all text-xs">
              <span className="font-mono font-medium">{l.file}:{l.line}</span> <span className="text-muted-foreground">{l.why}</span>
            </summary>
            <pre className="overflow-x-auto pt-1 font-mono text-[11px] leading-relaxed">{l.snippet}</pre>
          </details>
        ))}
        {insight.notes.map((n) => <p key={n} className="text-muted-foreground text-xs">{n}</p>)}
      </Part>
      <Part title="What to do next">
        <ol className="list-decimal pl-5">{insight.nextSteps.map((s) => <li key={s}>{s}</li>)}</ol>
      </Part>
      <Part title="AI suggestion">
        {ai ? (
          <p className="whitespace-pre-wrap">{ai}</p>
        ) : (
          <>
            <Button type="button" size="sm" variant="outline" className="w-fit" disabled={asking} onClick={ask}>
              <Sparkles aria-hidden className="size-3.5" />
              {asking ? "Asking..." : "Ask AI about this failure"}
            </Button>
            <p className="text-muted-foreground text-xs">Sends this failure and the code lines above to your selected model, with secrets masked. It can be wrong.</p>
          </>
        )}
      </Part>
    </div>
  );
}
