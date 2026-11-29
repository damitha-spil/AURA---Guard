// Settings > Quality work > Schedules: type a schedule in plain words, check what REO understood, save it.
// Pause or delete. Jobs run only while REO is open; only the engine's read-only list can be scheduled.
import * as React from "react";
import { CalendarClock, Pause, Play, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { EmptyState, Page, PageHeader, TableSkeleton } from "@/components/app/page";
import { apiDelete, apiGet, apiPatch, apiPost } from "@/lib/api";

interface Last { at: string; status: "ok" | "failed" | "timed-out"; note: string; output: string }
interface Row { id: string; phrase: string; summary: string; paused: boolean; running: boolean; timeLimitMin: number; outputCap: number; nextRun: string; last?: Last }
interface Reply { schedules: Row[]; tasks: string[]; limits: { timeLimitMin: number; maxTimeLimitMin: number; outputCap: number; maxOutputCap: number; concurrent: number } }

const when = (iso: string) => (Number.isNaN(Date.parse(iso)) ? "unknown" : new Date(iso).toLocaleString());

export function SchedulesView() {
  const [data, setData] = React.useState<Reply | null>(null);
  const [error, setError] = React.useState("");
  const [phrase, setPhrase] = React.useState("");
  const [minutes, setMinutes] = React.useState("");
  const [cap, setCap] = React.useState("");
  const [preview, setPreview] = React.useState<{ phrase: string; summary: string; nextRun: string } | null>(null);
  const [problem, setProblem] = React.useState("");

  const load = React.useCallback(async () => {
    const r = await apiGet<Reply>("/api/schedules");
    if (r.ok && Array.isArray(r.data.schedules)) { setData(r.data); setError(""); }
    else setError(r.error || "Could not read the schedules. Restart the engine if it was just updated.");
  }, []);
  React.useEffect(() => {
    void load();
    const t = window.setInterval(() => void load(), 15_000);
    return () => window.clearInterval(t);
  }, [load]);

  async function check(e: React.FormEvent) {
    e.preventDefault();
    setPreview(null);
    setProblem("");
    const r = await apiPost<{ summary: string; nextRun: string }>("/api/schedules/preview", { phrase });
    if (r.ok) setPreview({ phrase, summary: r.data.summary, nextRun: r.data.nextRun });
    else setProblem(r.error || "Could not read that.");
  }
  async function confirm() {
    if (!preview) return;
    const r = await apiPost("/api/schedules", { phrase: preview.phrase, ...(minutes ? { timeLimitMin: Number(minutes) } : {}), ...(cap ? { outputCap: Number(cap) } : {}) });
    if (!r.ok) return void toast.error(r.error || "Could not save the schedule.");
    setPreview(null);
    setPhrase("");
    void load();
  }
  async function pause(s: Row) {
    const r = await apiPatch(`/api/schedules/${s.id}`, { paused: !s.paused });
    if (!r.ok) toast.error(r.error || "Could not change the schedule.");
    void load();
  }
  async function remove(id: string) {
    const r = await apiDelete(`/api/schedules/${id}`);
    if (!r.ok) toast.error(r.error || "Could not delete the schedule.");
    void load();
  }

  return (
    <Page>
      <PageHeader title="Schedules" description="Run read-only jobs at set times. Schedules run only while SPIL REO is open; a time missed while it was closed is skipped. No Windows task is installed and no model is called." />

      <form onSubmit={check} className="grid gap-3 rounded-2xl border p-3">
        <div className="grid gap-1.5">
          <Label htmlFor="schedule-phrase">In plain words</Label>
          <Input id="schedule-phrase" value={phrase} maxLength={200} onChange={(e) => { setPhrase(e.target.value); setPreview(null); setProblem(""); }} placeholder="every weekday at 6pm run health" />
        </div>
        <div className="flex flex-wrap gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor="schedule-minutes" className="text-xs">Time limit, minutes (up to {data?.limits.maxTimeLimitMin ?? 30})</Label>
            <Input id="schedule-minutes" type="number" min={1} max={data?.limits.maxTimeLimitMin} value={minutes} onChange={(e) => setMinutes(e.target.value)} placeholder={String(data?.limits.timeLimitMin ?? 10)} className="w-40" />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="schedule-cap" className="text-xs">Output kept, characters (up to {data?.limits.maxOutputCap ?? 20000})</Label>
            <Input id="schedule-cap" type="number" min={500} max={data?.limits.maxOutputCap} value={cap} onChange={(e) => setCap(e.target.value)} placeholder={String(data?.limits.outputCap ?? 4000)} className="w-40" />
          </div>
        </div>
        {data && <p className="text-muted-foreground text-xs">Jobs you can name: {data.tasks.join(", ")}. {data.limits.concurrent === 1 ? "One job runs at a time" : `${data.limits.concurrent} jobs run at a time`}, and a schedule never overlaps itself.</p>}
        {problem && <p role="alert" className="text-destructive text-sm">{problem}</p>}
        {preview ? (
          <div role="status" className="bg-muted/40 flex flex-wrap items-center gap-2 rounded-xl border p-3 text-sm">
            <span className="min-w-0 flex-1">REO understood: <span className="font-medium">{preview.summary}</span>. First run {when(preview.nextRun)}.</span>
            <Button type="button" size="sm" onClick={() => void confirm()}>Save schedule</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setPreview(null)}>Change</Button>
          </div>
        ) : (
          <div><Button type="submit" disabled={!phrase.trim()}>Check</Button></div>
        )}
      </form>

      {!data && !error && <TableSkeleton rows={3} />}
      {error && <p role="alert" className="border-destructive/50 rounded-2xl border p-3 text-sm">{error}</p>}
      {data && data.schedules.length === 0 && <EmptyState icon={CalendarClock} title="No schedules" description="Type one above and check it before saving." />}
      {data && data.schedules.length > 0 && (
        <ul className="divide-y overflow-hidden rounded-2xl border">
          {data.schedules.map((s) => (
            <li key={s.id} className="grid gap-2 p-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1 font-medium break-words">{s.summary}</span>
                {s.running && <Badge>Running</Badge>}
                {s.paused && <Badge variant="outline">Paused</Badge>}
                {s.last && <Badge variant={s.last.status === "ok" ? "secondary" : "destructive"}>{s.last.status === "ok" ? "Last run ok" : s.last.status === "timed-out" ? "Last run timed out" : "Last run failed"}</Badge>}
                <Button variant="ghost" size="icon" aria-label={s.paused ? `Resume ${s.summary}` : `Pause ${s.summary}`} onClick={() => void pause(s)}>{s.paused ? <Play /> : <Pause />}</Button>
                <Button variant="ghost" size="icon" aria-label={`Delete ${s.summary}`} onClick={() => void remove(s.id)}><Trash2 /></Button>
              </div>
              <p className="text-muted-foreground text-xs">{s.paused ? "Not running while paused." : `Next run ${when(s.nextRun)}.`} Limit {s.timeLimitMin} min, keeps {s.outputCap.toLocaleString("en-US")} characters of output.</p>
              {s.last && (
                <details className="text-xs">
                  <summary className="cursor-pointer">{when(s.last.at)}: {s.last.note}</summary>
                  <pre className="bg-muted mt-1 max-h-56 overflow-auto rounded-md p-2 whitespace-pre-wrap">{s.last.output || "(no output)"}</pre>
                </details>
              )}
            </li>
          ))}
        </ul>
      )}
    </Page>
  );
}
