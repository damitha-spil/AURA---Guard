import * as React from "react";
import { AlertTriangle, Check, CircleSlash, Clock, FileText, Loader2, Play, RotateCcw, ShieldCheck, Square, Terminal, X } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FolderPicker } from "@/components/app/folder-picker";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { apiGet, apiPost } from "@/lib/api";
import { confirmedPost, confirmedStream } from "@/lib/confirmed-post";
import { fullQaPictureUrl } from "@/lib/full-qa";
import { applyLabEvent, emptyLabView, labViewFromReport, percent } from "@/lib/qa-lab";
import type { LabReport, LabView, LearnedLite } from "@/lib/qa-lab";
import { cn } from "@/lib/utils";

interface RepoItem { id: string; path: string }
interface RunItem { runId: string; repoName: string; commit: string; startedAt: string; verdict: string; failures: number; restored: boolean | null }
interface ScenarioItem { id: string; title: string; set: string; wordings: number; readOnly: boolean; stop: string }
interface Pending { runId: string; createdAt: string; folders: string[]; backupMissing: boolean }
const NO_SET = "none";
const CUSTOM = "custom";

const VERDICT: Record<string, { label: string; tone: string }> = {
  passed: { label: "Passed", tone: "text-emerald-600 dark:text-emerald-400" },
  failed: { label: "Failed", tone: "text-destructive" },
  incomplete: { label: "Incomplete: some parts did not run", tone: "text-amber-600 dark:text-amber-400" },
  cancelled: { label: "Stopped", tone: "text-muted-foreground" },
  blocked: { label: "Could not run", tone: "text-destructive" },
};

function Icon({ status, running }: { status?: string; running?: boolean }) {
  if (running) return <Loader2 aria-hidden className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none" />;
  if (status === "passed" || status === "pass" || status === "reached-approval") return <Check aria-hidden className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />;
  if (status === "failed" || status === "fail") return <X aria-hidden className="text-destructive size-3.5 shrink-0" />;
  if (status === "blocked" || status === "skipped") return <CircleSlash aria-hidden className="text-muted-foreground size-3.5 shrink-0" />;
  return <Clock aria-hidden className="text-muted-foreground size-3.5 shrink-0" />;
}

function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-1.5 border-t pt-3">
      <h4 className="text-xs font-semibold">{title}</h4>
      {children}
    </section>
  );
}

function Terminal_({ view }: { view: LabView }) {
  const ref = React.useRef<HTMLPreElement | null>(null);
  React.useEffect(() => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [view.lines.length]);
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <Terminal aria-hidden className="size-3.5" />
        <span className="text-xs font-semibold">Terminal</span>
        {view.state && <Badge variant="outline" className="text-[11px]">{view.state}</Badge>}
        <span className="text-muted-foreground text-[11px]">{view.lines.length} lines shown</span>
      </div>
      <pre ref={ref} aria-label="Terminal output of the app" className="bg-muted max-h-72 min-h-24 overflow-auto rounded-md p-2 font-mono text-[11px] leading-snug break-all whitespace-pre-wrap">
        {view.lines.length ? view.lines.map((l) => (l.stream === "stderr" ? `${l.text}` : l.text)).join("\n") : "No output yet."}
      </pre>
    </div>
  );
}

function ReportView({ r }: { r: LabReport }) {
  const verdict = VERDICT[r.verdict] ?? { label: r.verdict, tone: "" };
  const ev = r.scenarios.summary;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className={cn("text-sm font-semibold", verdict.tone)}>{verdict.label}</span>
        <span className="text-muted-foreground text-xs">{r.repoName} at {r.commit.slice(0, 10)}{r.dirty ? " (uncommitted changes)" : ""}, {Math.round(r.durationMs / 1000)} s</span>
      </div>
      {r.understanding && (
        <Block title="What REO understood about the repo first">
          <pre className="text-muted-foreground max-h-48 overflow-auto text-[11px] break-words whitespace-pre-wrap">{r.understanding}</pre>
        </Block>
      )}
      <Block title="The app's data after the run">
        {r.restore ? (
          <p className={cn("flex items-start gap-1.5 text-xs", r.restore.ok ? "text-emerald-600 dark:text-emerald-400" : "text-destructive")}>
            {r.restore.ok ? <ShieldCheck aria-hidden className="mt-0.5 size-3.5 shrink-0" /> : <AlertTriangle aria-hidden className="mt-0.5 size-3.5 shrink-0" />}
            <span className="min-w-0 break-words">{r.restore.ok ? `Restored and verified (${r.restore.folders.join(", ")}).` : r.restore.summary}</span>
          </p>
        ) : <p className="text-muted-foreground text-xs">Nothing was protected or restored. See the Protect phase.</p>}
        {r.restore && !r.restore.ok && r.restore.differences.slice(0, 10).map((d, i) => <p key={i} className="text-muted-foreground font-mono text-[11px] break-all">{d.target}/{d.path} {d.kind}</p>)}
        {r.residue.length > 0 && (
          <div className="text-muted-foreground text-xs">
            <p className="font-medium">Side effects a file copy cannot undo</p>
            <ul className="list-disc pl-4">{r.residue.map((x, i) => <li key={i} className="break-words">{x}</li>)}</ul>
          </div>
        )}
      </Block>
      {r.process.findings.length > 0 && (
        <Block title={`Errors, panics and crashes in the terminal (${r.process.findings.length})`}>
          {r.process.findings.slice(0, 12).map((f, i) => <p key={i} className="text-xs break-words"><Badge variant="outline" className="mr-1.5 text-[10px]">{f.kind}</Badge><span className="font-mono">{f.text}</span></p>)}
        </Block>
      )}
      <Block title={`Screens (${r.screens.length})`}>
        <div className="flex flex-col gap-1">
          {r.screens.map((s) => (
            <div key={s.route} className="flex min-w-0 flex-wrap items-baseline gap-x-3 text-xs">
              <Icon status={s.failures ? "failed" : s.visited ? "passed" : "skipped"} />
              <span className="min-w-0 font-medium break-all">{s.route || "first screen"}</span>
              <span className="text-muted-foreground">{s.used}/{s.found} pressed, {s.notPressed.length} not pressed{s.wordsMissing.length ? `, ${s.wordsMissing.length} learned words not seen` : ""}</span>
              {s.consoleErrors[0] && <span className="text-destructive min-w-0 break-words">{s.consoleErrors[0]}</span>}
            </div>
          ))}
        </div>
      </Block>
      {r.flows.length > 0 && (
        <Block title="Flows">
          {r.flows.map((f) => (
            <div key={f.flowId} className="flex min-w-0 flex-col gap-0.5 text-xs">
              <div className="flex items-center gap-1.5"><Icon status={f.status} /><span className="min-w-0 font-medium break-words">{f.title}</span><Badge variant="outline" className="text-[10px]">{f.status === "reached-approval" ? "reached approval, not approved" : f.status}</Badge></div>
              {f.reason && <p className="text-muted-foreground pl-5 break-words">{f.reason}</p>}
            </div>
          ))}
        </Block>
      )}
      {ev && (
        <Block title={`Scenarios: ${percent(ev.passRate)} pass rate${ev.previous ? ` (last run ${percent(ev.previous.passRate)})` : ""}`}>
          <p className="text-muted-foreground text-xs">{ev.passed} passed, {ev.failed} failed, {ev.skipped} not checked. {ev.newFailures.length ? `${ev.newFailures.length} new failure(s) since the last run. ` : ""}{ev.fixed.length ? `${ev.fixed.length} fixed.` : ""}</p>
          {r.scenarios.results.map((w, i) => (
            <div key={i} className="flex min-w-0 flex-col gap-0.5 text-xs">
              <div className="flex flex-wrap items-center gap-1.5"><Icon status={w.passRate === null ? "skipped" : w.passRate === 1 ? "passed" : "failed"} /><span className="min-w-0 break-words">{w.scenarioId}: {w.wording}</span><Badge variant="outline" className="text-[10px]">{percent(w.passRate)}</Badge></div>
              {w.criteria.filter((c) => c.status === "fail").map((c) => <p key={c.id} className="text-destructive pl-5 break-words">{c.id}: {c.detail}</p>)}
            </div>
          ))}
        </Block>
      )}
      {r.failures.length > 0 && (
        <Block title={`Findings (${r.failures.length})`}>
          {r.failures.map((f) => (
            <div key={f.id} className="flex min-w-0 flex-col gap-1 text-xs">
              <p className="break-words"><Badge variant="outline" className="mr-1.5 text-[10px]">{f.severity}</Badge>{f.title}</p>
              <p className="text-muted-foreground break-words">Expected: {f.expected}. Actual: {f.actual}</p>
              {f.screenshot && <img src={fullQaPictureUrl(f.screenshot)} alt={`Screenshot for ${f.title}`} className="max-h-48 max-w-full rounded-md border object-contain" />}
            </div>
          ))}
        </Block>
      )}
      <Block title={`Not covered (${r.notCovered.length})`}>
        {r.notCovered.length ? r.notCovered.map((n, i) => <p key={i} className="text-muted-foreground text-xs break-words"><span className="text-foreground font-medium">{n.what}:</span> {n.why}</p>) : <p className="text-muted-foreground text-xs">Nothing recorded.</p>}
      </Block>
    </div>
  );
}

export function QaLabPanel() {
  const [repos, setRepos] = React.useState<RepoItem[]>([]);
  const [repoId, setRepoId] = React.useState(CUSTOM);
  const [repoPath, setRepoPath] = React.useState("");
  const [picking, setPicking] = React.useState(false);
  const [learned, setLearned] = React.useState<LearnedLite | null>(null);
  const [learning, setLearning] = React.useState(false);
  const [commandId, setCommandId] = React.useState("");
  const [startApp, setStartApp] = React.useState(true);
  const [stopFirst, setStopFirst] = React.useState(false);
  const [set, setSet] = React.useState(NO_SET);
  const [mcpUrl, setMcpUrl] = React.useState("");
  const [shapeUrl, setShapeUrl] = React.useState("");
  const [view, setView] = React.useState<LabView | null>(null);
  const [running, setRunning] = React.useState(false);
  const [runs, setRuns] = React.useState<RunItem[]>([]);
  const [pending, setPending] = React.useState<Pending[]>([]);
  const [scenarios, setScenarios] = React.useState<{ found: boolean; list: ScenarioItem[]; problems: number } | null>(null);
  const abortRef = React.useRef<AbortController | null>(null);

  const refresh = React.useCallback(async () => {
    const [a, b, c] = await Promise.all([
      apiGet<{ repos: RepoItem[] }>("/api/qa/lab/repos"), apiGet<{ runs: RunItem[] }>("/api/qa/lab/runs"), apiGet<{ pending: Pending[] }>("/api/qa/lab/status"),
    ]);
    if (a.ok) setRepos(a.data.repos ?? []);
    if (b.ok) setRuns((b.data.runs ?? []).slice(0, 8));
    if (c.ok) setPending(c.data.pending ?? []);
  }, []);
  React.useEffect(() => { void refresh(); }, [refresh]);

  const target = (): Record<string, unknown> => (repoId !== CUSTOM ? { repoId } : { repoPath: repoPath.trim() });
  const hasTarget = repoId !== CUSTOM || repoPath.trim().length > 0;

  async function learn(force: boolean) {
    setLearning(true);
    const r = await apiPost<{ learned: LearnedLite; error?: string }>("/api/qa/lab/learn", { ...target(), force });
    setLearning(false);
    if (!r.ok) return void toast.error(r.error ?? "Could not read that repository.");
    setLearned(r.data.learned);
    setCommandId(r.data.learned.runCommands[0]?.id ?? "");
    if (!mcpUrl && r.data.learned.qaMcp) setMcpUrl(r.data.learned.qaMcp.url);
    toast.success(r.data.learned.cached ? "Read from the saved copy for this commit." : "Learned the repo.");
    const q = repoId !== CUSTOM ? `repoId=${encodeURIComponent(repoId)}` : `repoPath=${encodeURIComponent(repoPath.trim())}`;
    const sc = await apiGet<{ found: boolean; scenarios: ScenarioItem[]; problems: unknown[] }>(`/api/qa/lab/scenarios?${q}`);
    setScenarios(sc.ok ? { found: sc.data.found, list: sc.data.scenarios, problems: sc.data.problems.length } : null);
  }

  async function runLab() {
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setRunning(true);
    setView(emptyLabView());
    try {
      await confirmedStream("/api/qa/lab/run", {
        ...target(), startApp, ...(startApp && stopFirst ? { stopRunning: true } : {}), ...(commandId && startApp ? { commandId } : {}), ...(mcpUrl.trim() ? { mcpUrl: mcpUrl.trim() } : {}),
        ...(set !== NO_SET ? { set } : {}), ...(shapeUrl.trim() ? { shapeServiceUrl: shapeUrl.trim() } : {}),
      }, (ev) => {
        if (ev["kind"]) setView((p) => applyLabEvent(p ?? emptyLabView(), ev));
        else if (ev["type"] === "error" || ev["kind"] === "error") toast.error(String(ev["error"] ?? ev["message"] ?? "The QA Lab failed."));
        if (ev["kind"] === "error") toast.error(String(ev["error"]));
      }, ctrl.signal);
    } catch (e) {
      if ((e as Error)?.name !== "AbortError") toast.error((e as Error).message);
    } finally {
      abortRef.current = null;
      setRunning(false);
      void refresh();
    }
  }

  async function stop() {
    await apiPost("/api/qa/lab/stop", {});
    abortRef.current?.abort();
  }

  async function restore(runId: string) {
    const r = await confirmedPost<{ result: { ok: boolean; summary: string } }>("/api/qa/lab/restore", { runId });
    if (!r.ok) return void toast.error(r.error ?? "Could not restore.");
    if (r.data.result.ok) toast.success(r.data.result.summary); else toast.error(r.data.result.summary);
    void refresh();
  }

  async function openRun(runId: string) {
    const r = await apiGet<{ report: LabReport }>(`/api/qa/lab/runs/${encodeURIComponent(runId)}`);
    if (r.ok) setView(labViewFromReport(r.data.report));
  }

  async function makeFixtures() {
    const r = await apiPost<{ files: { name: string }[] }>("/api/qa/lab/fixtures", {});
    if (r.ok) toast.success(`Made ${r.data.files.length} sample files (invented data).`); else toast.error(r.error ?? "Could not make the sample files.");
  }

  const cmd = learned?.runCommands.find((c) => c.id === commandId);
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {pending.length > 0 && (
        <Card className="border-amber-500/50">
          <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4">
            <p className="min-w-0 text-xs break-words"><AlertTriangle aria-hidden className="mr-1.5 inline size-3.5 text-amber-600" />A QA run was interrupted. The app's data may not be as it was ({pending[0]!.folders.join(", ")}). Close the app, then restore it.</p>
            <Button type="button" size="sm" disabled={running} onClick={() => void restore(pending[0]!.runId)}><RotateCcw className="size-3.5" />Restore app to before QA</Button>
          </CardContent>
        </Card>
      )}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2 text-sm"><FileText className="size-4 text-primary" />Autonomous lab</CardTitle>
          <CardDescription className="text-xs">Point REO at a local repo. It learns the repo, runs the app, presses only ordinary controls, runs sample flows, then puts the app's data back and writes one report.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid min-w-0 gap-1.5">
              <Label className="text-xs" htmlFor="lab-repo">Repository</Label>
              <Select value={repoId} onValueChange={setRepoId}>
                <SelectTrigger id="lab-repo" className="h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {repos.map((r) => <SelectItem key={r.id} value={r.id}>{r.id}</SelectItem>)}
                  <SelectItem value={CUSTOM}>Another folder on this PC</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {repoId === CUSTOM && (
              <div className="grid min-w-0 gap-1.5">
                <Label className="text-xs" htmlFor="lab-path">Folder</Label>
                <div className="flex min-w-0 gap-2">
                  <Input id="lab-path" className="h-8 min-w-0 flex-1 font-mono text-xs" value={repoPath} onChange={(e) => setRepoPath(e.target.value)} placeholder="Choose a git repository folder" />
                  <Button type="button" size="sm" variant="outline" className="h-8 shrink-0" onClick={() => setPicking(true)}>Browse…</Button>
                </div>
                <FolderPicker open={picking} start={repoPath} onClose={() => setPicking(false)} onPick={(p) => { setRepoPath(p); setPicking(false); }} />
              </div>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" disabled={!hasTarget || learning || running} onClick={() => void learn(false)}>{learning ? <Loader2 className="size-3.5 animate-spin" /> : <FileText className="size-3.5" />}Learn the repo</Button>
            {learned && <Button type="button" size="sm" variant="ghost" disabled={learning || running} onClick={() => void learn(true)}>Learn again</Button>}
            <Button type="button" size="sm" variant="ghost" disabled={running} onClick={() => void makeFixtures()}>Make sample files</Button>
          </div>
        </CardContent>
      </Card>

      {learned && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">What REO learned about {learned.repoName}</CardTitle>
            <CardDescription className="text-xs">Commit {learned.commit.slice(0, 10)}{learned.dirty ? " with uncommitted changes" : ""}. {learned.cached ? "From the saved copy." : "Just read."} {learned.counts.docs} docs, {learned.screens.length} screens, {learned.runCommands.length} run commands.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3 text-xs">
            {learned.understanding && (
            <section className="flex min-w-0 flex-col gap-1.5">
              <h4 className="text-xs font-semibold">What REO understood first</h4>
              <p className="break-words">{learned.understanding.whatItIs}</p>
              <p className="text-muted-foreground break-words">{learned.understanding.howToRun}</p>
              {learned.understanding.rulesAndLimits.length > 0 && (
                <ul className="text-muted-foreground list-disc pl-4">{learned.understanding.rulesAndLimits.slice(0, 5).map((r, i) => <li key={i} className="break-words">{r}</li>)}</ul>
              )}
              <p className="text-muted-foreground text-[11px] break-words">Built from {learned.understanding.sources.slice(0, 6).join(", ") || "no document"}.</p>
            </section>
            )}
            {learned.notes.map((n, i) => <p key={i} className="text-amber-700 dark:text-amber-400 break-words">{n}</p>)}
            <Block title={`Feature map (${learned.featureMap.length})`}>
              <div className="flex flex-wrap gap-1.5">{learned.featureMap.slice(0, 60).map((f) => <Badge key={f.id} variant="outline" className="max-w-full truncate text-[11px]" title={f.expectedResult}>{f.entryPoint}</Badge>)}</div>
            </Block>
            <Block title={`Test ideas (${learned.testIdeas.length})`}>
              <ul className="text-muted-foreground list-disc pl-4">{learned.testIdeas.slice(0, 8).map((t) => <li key={t.id} className="break-words">{t.title}</li>)}</ul>
              {learned.flowIdeas.length > 0 && <p className="text-muted-foreground">Flows offered: {learned.flowIdeas.map((f) => f.title).join("; ")}</p>}
            </Block>
            <Block title="Rules found in the repo's own docs">
              {learned.rules.length ? <ul className="text-muted-foreground list-disc pl-4">{learned.rules.slice(0, 6).map((r, i) => <li key={i} className="break-words">{r.text}</li>)}</ul> : <p className="text-muted-foreground">None found.</p>}
            </Block>
            <Block title={`Scenarios in the repo (${scenarios?.list.length ?? 0})`}>
              {scenarios?.found ? (
                <ul className="text-muted-foreground list-disc pl-4">{scenarios.list.map((x) => <li key={x.id} className="break-words">{x.title} ({x.set}, {x.wordings} wordings{x.readOnly ? ", read-only" : ""})</li>)}</ul>
              ) : <p className="text-muted-foreground">This repo has no scenarios folder. Scenarios belong to the app: add a folder named &lt;NAME&gt;-scenarios at its root.</p>}
              {scenarios && scenarios.problems > 0 && <p className="text-amber-700 dark:text-amber-400">{scenarios.problems} scenario file(s) could not be used.</p>}
            </Block>
            <Block title="How to run it">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="grid min-w-0 gap-1.5">
                  <Label className="text-xs" htmlFor="lab-cmd">Command (from the repo's docs and scripts)</Label>
                  <Select value={commandId} onValueChange={setCommandId} disabled={!startApp}>
                    <SelectTrigger id="lab-cmd" className="h-8 text-xs"><SelectValue placeholder="No command found" /></SelectTrigger>
                    <SelectContent>{learned.runCommands.map((c) => <SelectItem key={c.id} value={c.id}>{c.label}</SelectItem>)}</SelectContent>
                  </Select>
                  {cmd && <p className="text-muted-foreground text-[11px] break-all">Found in {cmd.source}. Runs in {cmd.cwd === "." ? "the repo folder" : cmd.cwd}. No shell is used.</p>}
                </div>
                <div className="grid min-w-0 gap-1.5">
                  <Label className="text-xs" htmlFor="lab-mcp">QA MCP address (local only)</Label>
                  <Input id="lab-mcp" className="h-8 font-mono text-xs" value={mcpUrl} onChange={(e) => setMcpUrl(e.target.value)} placeholder="http://127.0.0.1:port/mcp" />
                </div>
              </div>
              {learned.rejectedCommands.length > 0 && <p className="text-muted-foreground text-[11px]">Not offered: {learned.rejectedCommands.slice(0, 3).map((r) => `${r.text} (${r.reason})`).join("; ")}</p>}
            </Block>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardContent className="flex flex-col gap-3 p-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="grid min-w-0 gap-1.5">
              <Label className="text-xs" htmlFor="lab-mode">App</Label>
              <Select value={!startApp ? "attach" : stopFirst ? "restart" : "start"} onValueChange={(v) => { setStartApp(v !== "attach"); setStopFirst(v === "restart"); }}>
                <SelectTrigger id="lab-mode" className="h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="start">Start it for me (data is protected)</SelectItem>
                  <SelectItem value="restart">Stop the running copy, then start it (data is protected)</SelectItem>
                  <SelectItem value="attach">It is already running (data is not protected)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="grid min-w-0 gap-1.5">
              <Label className="text-xs" htmlFor="lab-set">Scenarios</Label>
              <Select value={set} onValueChange={setSet}>
                <SelectTrigger id="lab-set" className="h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_SET}>None</SelectItem>
                  <SelectItem value="quick">Quick set (about 10 minutes)</SelectItem>
                  <SelectItem value="full">Full set</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="grid min-w-0 gap-1.5">
              <Label className="text-xs" htmlFor="lab-shape">Shape service address (optional, read-only checks)</Label>
              <Input id="lab-shape" className="h-8 font-mono text-xs" value={shapeUrl} onChange={(e) => setShapeUrl(e.target.value)} placeholder="Leave empty to skip" />
            </div>
          </div>
          <p className="text-muted-foreground text-[11px]">Safe mode: only ordinary controls are pressed. Anything that saves, sends, approves or deletes is listed, never pressed, and every approval stops the run. Sample data only.</p>
          <div className="flex flex-wrap items-center gap-2">
            {running ? (
              <Button type="button" size="sm" variant="destructive" onClick={() => void stop()}><Square className="size-3.5" />Stop and restore</Button>
            ) : (
              <Button type="button" size="sm" disabled={!hasTarget || (startApp && !commandId)} onClick={() => void runLab()}><Play className="size-3.5" />Run the QA Lab</Button>
            )}
            {view?.running && <span className="text-muted-foreground text-xs">Now: {view.plan.find((p) => p.id === view.running)?.title}</span>}
          </div>
        </CardContent>
      </Card>

      {view && (
        <Card>
          <CardContent className="flex min-w-0 flex-col gap-3 p-4">
            {view.waiting && <p className="text-amber-700 dark:text-amber-400 text-xs">{view.waiting}</p>}
            <div className="flex flex-col gap-1">
              {view.plan.map((p) => {
                const done = view.phases.find((x) => x.id === p.id);
                return (
                  <div key={p.id} className="flex min-w-0 items-baseline gap-2 text-xs">
                    <Icon status={done?.status} running={view.running === p.id} />
                    <span className="min-w-0 font-medium">{p.title}</span>
                    {done?.reason && <span className="text-muted-foreground min-w-0 break-words">{done.reason}</span>}
                  </div>
                );
              })}
            </div>
            {(startApp || view.lines.length > 0) && <Terminal_ view={view} />}
            {view.report ? <ReportView r={view.report} /> : <p className="text-muted-foreground text-xs">{view.screens.length} screens checked, {view.flows.length} flows, {view.scenarios.length} scenario wordings so far.</p>}
          </CardContent>
        </Card>
      )}

      {runs.length > 0 && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Saved runs</CardTitle></CardHeader>
          <CardContent className="flex flex-col gap-1">
            {runs.map((r) => (
              <button key={r.runId} type="button" onClick={() => void openRun(r.runId)} className="hover:bg-muted/60 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 rounded-md px-2 py-1 text-left text-xs">
                <span className="font-medium">{r.repoName}</span>
                <span className="text-muted-foreground">{r.commit}, {new Date(r.startedAt).toLocaleString()}</span>
                <Badge variant="outline" className="text-[10px]">{r.verdict}</Badge>
                <span className="text-muted-foreground">{r.failures} finding(s){r.restored === null ? "" : r.restored ? ", data restored" : ", data NOT restored"}</span>
              </button>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
