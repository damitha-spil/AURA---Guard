// Tool health and setup: a table of what is installed, and one consent window that installs the
// missing tools. Nothing downloads before the person presses Install in that window.
import * as React from "react";
import { Check, CircleSlash, Loader2, RefreshCw, TriangleAlert, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { apiGet, streamNdjson } from "@/lib/api";

export interface ToolRow {
  tool: string; required: boolean; installable: boolean; state: "installed" | "missing" | "outdated" | "failed";
  version?: string; file?: string; purpose: string; note: string; fix: string; detail?: string;
}
export interface ToolsReport { checkedAt: string; tools: ToolRow[]; missingRequired: string[]; missingOptional: string[]; busy: boolean }

/** Names of missing tools the person has already seen and skipped. A new missing tool shows the window again. */
const DISMISSED_KEY = "reo.toolSetup.dismissed";
const readDismissed = (): string[] => {
  try { const v = JSON.parse(localStorage.getItem(DISMISSED_KEY) ?? "[]") as unknown; return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []; } catch { return []; }
};

export function useTools() {
  const [report, setReport] = React.useState<ToolsReport | null>(null);
  const [error, setError] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const load = React.useCallback(async (recheck = false) => {
    setBusy(true);
    setError("");
    const r = await apiGet<ToolsReport>(`/api/health/tools${recheck ? "?recheck=1" : ""}`);
    setBusy(false);
    if (r.ok && Array.isArray(r.data.tools)) setReport(r.data);
    else setError(r.error || "The engine did not return the tool list.");
  }, []);
  React.useEffect(() => { void load(); }, [load]);
  return { report, error, busy, load };
}

const stateLabel: Record<string, string> = { installed: "Installed", missing: "Missing", outdated: "Outdated", failed: "Check failed" };

function StateIcon({ state }: { state: string }) {
  if (state === "installed" || state === "ready") return <Check aria-hidden className="size-4 text-emerald-600 dark:text-emerald-400" />;
  if (state === "running") return <Loader2 aria-hidden className="size-4 animate-spin motion-reduce:animate-none" />;
  if (state === "failed") return <X aria-hidden className="text-destructive size-4" />;
  if (state === "outdated") return <TriangleAlert aria-hidden className="size-4 text-amber-600 dark:text-amber-400" />;
  return <CircleSlash aria-hidden className="text-muted-foreground size-4" />;
}

interface StepState { state: string; note: string }

export function ToolSetupDialog({ open, onOpenChange, tools, onFinished }: { open: boolean; onOpenChange: (o: boolean) => void; tools: ToolRow[]; onFinished: () => void }) {
  const installable = React.useMemo(() => tools.filter((t) => t.installable && t.state !== "installed"), [tools]);
  const [picked, setPicked] = React.useState<Set<string>>(new Set());
  const [steps, setSteps] = React.useState<Record<string, StepState>>({});
  const [running, setRunning] = React.useState(false);
  const [finished, setFinished] = React.useState(false);
  const [restart, setRestart] = React.useState(false);
  const [message, setMessage] = React.useState("");
  const [notInstalled, setNotInstalled] = React.useState<string[]>([]);
  const ctrl = React.useRef<AbortController | null>(null);
  const wasOpen = React.useRef(false);

  React.useEffect(() => {
    // Reset only when the window opens. The re-check after an install must not wipe the result.
    if (open && !wasOpen.current) { setPicked(new Set(installable.map((t) => t.tool))); setSteps({}); setFinished(false); setMessage(""); setRestart(false); setNotInstalled([]); }
    wasOpen.current = open;
  }, [open, installable]);

  const start = async (only?: string[]) => {
    const names = only ?? [...picked];
    if (!names.length) return;
    setRunning(true); setFinished(false); setMessage(""); setNotInstalled([]);
    ctrl.current = new AbortController();
    await streamNdjson("/api/health/setup", { tools: names }, (ev) => {
      if (ev.type === "step") setSteps((s) => ({ ...s, [String(ev.tool)]: { state: String(ev.state), note: String(ev.note ?? "") } }));
      else if (ev.type === "done") {
        // Success comes from the engine's fresh check, not from the script finishing.
        const rows = (ev.report as ToolsReport | undefined)?.tools ?? [];
        setNotInstalled(names.filter((n) => rows.find((r) => r.tool === n)?.state !== "installed"));
        setRestart(ev.restartNeeded === true); setFinished(true);
      }
      else if (ev.type === "error") setMessage(String(ev.message ?? "The setup stopped."));
    }, ctrl.current.signal).catch(() => setMessage("The setup was stopped."));
    setRunning(false);
    onFinished();
  };

  const failed = notInstalled;
  const shown = tools.filter((t) => t.installable || t.state !== "installed");
  const allGood = tools.length > 0 && tools.every((t) => t.state === "installed");
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!running) onOpenChange(o); }}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Set up tools for QA</DialogTitle>
          <DialogDescription>
            Nothing is installed until you press Install. Each tool below downloads from its own source, and some ask for administrator approval or have their own licence. Pick what you want.
          </DialogDescription>
        </DialogHeader>
        <ul className="flex flex-col gap-3">
          {shown.map((t) => {
            const done = t.state === "installed";
            // A finished step that the fresh check does not confirm is not shown as a success.
            const step = done || notInstalled.includes(t.tool) ? undefined : steps[t.tool];
            const can = t.installable && !done;
            return (
              <li key={t.tool} className="flex items-start gap-3">
                <Checkbox id={`setup-${t.tool}`} disabled={!can || running} checked={done || (can && picked.has(t.tool))} onCheckedChange={(c) => setPicked((p) => { const n = new Set(p); if (c) n.add(t.tool); else n.delete(t.tool); return n; })} className="mt-0.5" />
                <div className="min-w-0 flex-1">
                  <Label htmlFor={`setup-${t.tool}`} className="flex flex-wrap items-center gap-2">
                    {t.tool}
                    <Badge variant={t.required ? "destructive" : "secondary"}>{t.required ? "required" : "optional"}</Badge>
                    {done && <span className="flex items-center gap-1 text-xs font-normal"><StateIcon state="installed" />Installed{t.version ? `, ${t.version}` : ""}</span>}
                    {finished && notInstalled.includes(t.tool) && <span className="flex items-center gap-1 text-xs font-normal"><StateIcon state="failed" />Not installed</span>}
                    {step && <span className="flex items-center gap-1 text-xs font-normal"><StateIcon state={step.state} />{step.state}</span>}
                  </Label>
                  <p className="text-muted-foreground text-xs">{t.purpose}</p>
                  <p className="text-muted-foreground text-xs">{t.note}</p>
                  {!done && !t.installable && <p className="text-xs">This one comes with the REO installer, or install it yourself: {t.fix}</p>}
                  {!done && steps[t.tool]?.note && <p className="text-destructive text-xs break-words">{steps[t.tool]?.note}</p>}
                </div>
              </li>
            );
          })}
        </ul>
        {allGood && <p role="status" className="flex items-center gap-2 text-sm font-medium"><StateIcon state="installed" />All good. Every QA tool is installed and ready.</p>}
        {!allGood && installable.length === 0 && <p className="text-sm">Everything REO can install is already installed. Check the items still listed above.</p>}
        {message && <p role="alert" className="text-destructive text-sm">{message}</p>}
        {finished && !failed.length && !allGood && <p role="status" className="text-sm">Success. The tools you picked are installed.{restart ? " Restart REO so every tool is found." : ""}</p>}
        {finished && failed.length > 0 && <p role="status" className="text-sm">{failed.length} tool(s) did not install. You can retry them.{restart ? " Restart REO first if the tool says it was not found." : ""}</p>}
        <DialogFooter>
          {running ? (
            <Button type="button" variant="destructive" onClick={() => ctrl.current?.abort()}>Cancel</Button>
          ) : (
            <>
              <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{finished || installable.length === 0 ? "Close" : "Skip for now"}</Button>
              {failed.length > 0 && <Button type="button" variant="outline" onClick={() => void start(failed)}>Retry failed</Button>}
              {!finished && installable.length > 0 && <Button type="button" disabled={!picked.size} onClick={() => void start()}>Install {picked.size} tool{picked.size === 1 ? "" : "s"}</Button>}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ToolSetupPanel() {
  const { report, error, busy, load } = useTools();
  const [open, setOpen] = React.useState(false);
  const missing = report?.tools.filter((t) => t.state !== "installed" && t.installable) ?? [];
  return (
    <section aria-label="QA tools" className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <h2 className="text-base font-semibold">QA tools</h2>
        <div className="ml-auto flex gap-2">
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void load(true)}><RefreshCw aria-hidden className="size-3.5" />Re-check</Button>
          <Button type="button" size="sm" disabled={!missing.length || busy} onClick={() => setOpen(true)}>Install missing ({missing.length})</Button>
        </div>
      </div>
      {error && <p role="alert" className="text-destructive text-sm">{error}</p>}
      {!report && !error && <Skeleton className="h-24 w-full" />}
      {report && report.tools.length > 0 && report.tools.every((t) => t.state === "installed") && (
        <p role="status" className="flex items-center gap-2 text-sm font-medium"><StateIcon state="installed" />All good. Every QA tool is installed and ready.</p>
      )}
      {report && (
        <ul className="divide-y rounded-lg border">
          {report.tools.map((t) => (
            <li key={t.tool} className="flex items-start gap-3 px-3 py-2 text-sm">
              <span className="mt-0.5"><StateIcon state={t.state} /></span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{t.tool}</span>
                  <Badge variant={t.required ? "destructive" : "secondary"}>{t.required ? "required" : "optional"}</Badge>
                  <span className="text-muted-foreground text-xs">{stateLabel[t.state]}{t.version ? `, ${t.version}` : ""}{t.file ? `, ${t.file}` : ""}</span>
                </div>
                <p className="text-muted-foreground text-xs">{t.purpose}</p>
                {t.detail && <p className="text-muted-foreground text-xs">{t.detail}</p>}
                {t.state !== "installed" && <p className="text-xs break-words">{t.fix}</p>}
              </div>
            </li>
          ))}
        </ul>
      )}
      {report && <ToolSetupDialog open={open} onOpenChange={setOpen} tools={report.tools} onFinished={() => void load(true)} />}
    </section>
  );
}

/** Shown once per set of missing tools, when something required or recommended is missing. */
export function FirstRunSetup() {
  const { report, load } = useTools();
  const [open, setOpen] = React.useState(false);
  const shown = React.useRef(false);
  React.useEffect(() => {
    if (!report || shown.current) return;
    const missing = report.tools.filter((t) => t.state !== "installed" && (t.required || t.installable)).map((t) => t.tool);
    const seen = new Set(readDismissed());
    if (missing.some((m) => !seen.has(m))) { shown.current = true; setOpen(true); }
  }, [report]);
  if (!report) return null;
  return (
    <ToolSetupDialog
      open={open}
      tools={report.tools}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) {
          const missing = report.tools.filter((t) => t.state !== "installed" && (t.required || t.installable)).map((t) => t.tool);
          try { localStorage.setItem(DISMISSED_KEY, JSON.stringify([...new Set([...readDismissed(), ...missing])])); } catch { /* the window may show again */ }
        }
      }}
      onFinished={() => void load(true)}
    />
  );
}
