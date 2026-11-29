// Pieces around the chat box: the skill picker, the context estimate, the chat's to-do list, the slow-reply
// notice and the choices of a clarifying question. Plain React text only.
import * as React from "react";
import { GraduationCap, ListTodo, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { apiGet, apiPost } from "@/lib/api";
import { toast } from "sonner";
import { meterLine, type Meter } from "@/lib/context-meter";
import { slowNotice } from "@/lib/slow-notice";

export interface PickedSkill { name: string; chars: number }
interface SkillRow { name: string; description: string; category: string }

/** Picks one skill from REO's own list. Only its name is sent with a message; the engine reads the text. */
export function SkillPicker({ picked, disabled, onPick }: { picked: PickedSkill | null; disabled?: boolean; onPick: (s: PickedSkill | null) => void }) {
  const [open, setOpen] = React.useState(false);
  const [rows, setRows] = React.useState<SkillRow[] | null>(null);
  const [error, setError] = React.useState("");
  const [query, setQuery] = React.useState("");
  React.useEffect(() => {
    if (!open) return;
    let stop = false;
    void apiGet<{ skills: SkillRow[] }>("/api/skills").then((r) => {
      if (stop) return;
      if (r.ok && Array.isArray(r.data.skills)) { setRows(r.data.skills); setError(""); }
      else setError(r.error || "Could not read the skill list.");
    });
    return () => { stop = true; };
  }, [open]);

  async function choose(name: string) {
    setOpen(false);
    onPick({ name, chars: 0 });
    const r = await apiGet<{ body?: string }>(`/api/skill?name=${encodeURIComponent(name)}`);
    if (r.ok) onPick({ name, chars: r.data.body?.length ?? 0 });
  }

  const q = query.trim().toLowerCase();
  const shown = (rows ?? []).filter((s) => `${s.name} ${s.description}`.toLowerCase().includes(q));
  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button type="button" size="sm" variant={picked ? "secondary" : "ghost"} disabled={disabled} className="h-7 gap-1 rounded-full px-2.5 text-[11px]" title="Pick one skill for this chat. It works in Agent mode.">
            <GraduationCap className="size-3" />
            Skill
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="grid w-80 gap-2 p-2">
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search skills" aria-label="Search skills" className="h-8" />
          {error && <p role="alert" className="text-destructive px-1 text-xs">{error}</p>}
          {!error && rows === null && <p className="text-muted-foreground px-1 text-xs">Loading...</p>}
          {rows !== null && shown.length === 0 && <p className="text-muted-foreground px-1 text-xs">No skill matches.</p>}
          <ul className="max-h-64 overflow-y-auto">
            {shown.map((s) => (
              <li key={s.name}>
                <button type="button" onClick={() => void choose(s.name)} aria-pressed={picked?.name === s.name} className="hover:bg-muted focus-visible:ring-ring/50 w-full rounded-lg px-2 py-1.5 text-left outline-none focus-visible:ring-[3px]">
                  <span className="block text-xs font-medium">{s.name}</span>
                  <span className="text-muted-foreground line-clamp-2 block text-[11px]">{s.description}</span>
                </button>
              </li>
            ))}
          </ul>
        </PopoverContent>
      </Popover>
      {picked && (
        <span className="bg-muted flex h-7 max-w-52 items-center gap-1 rounded-full border pr-1 pl-2.5 text-[11px]">
          <span className="truncate">{picked.name}{disabled ? " (needs Agent)" : ""}</span>
          <button type="button" aria-label={`Remove the skill ${picked.name}`} onClick={() => onPick(null)} className="hover:bg-background focus-visible:ring-ring/50 rounded-full p-0.5 outline-none focus-visible:ring-[3px]">
            <X className="size-3" />
          </button>
        </span>
      )}
    </>
  );
}

export function ContextMeter({ value }: { value: Meter }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 mx-auto mt-1 block rounded text-center text-xs outline-none focus-visible:ring-[3px]">
          Next message: {meterLine(value).replace(/^About/, "about")}
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-72 p-3 text-xs">
        <p className="mb-2 font-medium">Estimate of what the next message sends</p>
        <dl className="grid gap-1">
          {value.parts.map((p) => (
            <div key={p.label} className="flex justify-between gap-3">
              <dt className="text-muted-foreground">{p.label}</dt>
              <dd>{p.tokens.toLocaleString("en-US")}</dd>
            </div>
          ))}
        </dl>
        <p className="text-muted-foreground mt-2">About 4 characters make a token. Sources REO finds and tool results are not counted, so the real number can be higher.</p>
      </PopoverContent>
    </Popover>
  );
}

const DISMISSED = "reo.repeats.dismissed";
const readDismissed = (): string[] => {
  try { const v: unknown = JSON.parse(window.localStorage.getItem(DISMISSED) || "[]"); return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []; } catch { return []; }
};

/** A request asked several times: REO offers to keep it as a saved prompt. Nothing is saved without the button. */
export function RepeatSuggestion() {
  const [item, setItem] = React.useState<{ text: string; times: number } | null>(null);
  React.useEffect(() => {
    let stop = false;
    void apiGet<{ repeats?: { text: string; times: number }[] }>("/api/suggestions/repeats").then((r) => {
      const hidden = readDismissed();
      if (!stop && r.ok) setItem((r.data.repeats ?? []).find((x) => !hidden.includes(x.text)) ?? null);
    });
    return () => { stop = true; };
  }, []);
  if (!item) return null;
  const dismiss = () => {
    try { window.localStorage.setItem(DISMISSED, JSON.stringify([...readDismissed(), item.text].slice(-20))); } catch { /* private mode */ }
    setItem(null);
  };
  async function save() {
    const r = await apiPost("/api/prompts", { name: item!.text.slice(0, 40), text: item!.text });
    if (!r.ok) return void toast.error(r.error || "Could not save the prompt.");
    toast.success("Saved. It is under Saved prompts in the chat box.");
    setItem(null);
  }
  return (
    <div className="bg-muted/40 mx-auto flex w-full max-w-xl flex-wrap items-center gap-2 rounded-2xl border p-3 text-xs">
      <span className="min-w-0 flex-1 break-words">You have asked something like this {item.times} times: <span className="font-medium">{item.text.slice(0, 160)}</span></span>
      <Button type="button" size="sm" onClick={() => void save()}>Save as prompt</Button>
      <Button type="button" size="sm" variant="ghost" onClick={dismiss}>Not now</Button>
    </div>
  );
}

export interface Todo { text: string; done: boolean }

/** The chat's to-do list, kept by agent mode. The owner can tick items or clear the list. */
export function TodoPanel({ items, disabled, onChange }: { items: Todo[]; disabled?: boolean; onChange: (items: Todo[]) => void }) {
  if (!items.length) return null;
  const done = items.filter((t) => t.done).length;
  return (
    <section aria-label="To-do list of this chat" className="bg-muted/40 mb-2 rounded-2xl border px-3 py-2 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 font-medium"><ListTodo className="size-3.5" /> To-do {done}/{items.length}</span>
        <Button type="button" variant="ghost" size="sm" className="h-6 px-2 text-xs" disabled={disabled} onClick={() => onChange([])}>Clear list</Button>
      </div>
      <ul className="mt-1 max-h-36 space-y-1 overflow-y-auto">
        {items.map((t, i) => (
          <li key={i}>
            <label className="flex items-start gap-2">
              <Checkbox checked={t.done} disabled={disabled} onCheckedChange={(v) => onChange(items.map((x, k) => (k === i ? { ...x, done: v === true } : x)))} />
              <span className={t.done ? "text-muted-foreground break-words line-through" : "break-words"}>{t.text}</span>
            </label>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** What the running reply last reported: when, and which step. */
export interface Activity { at: number; step: string }

const PING_TIMEOUT_MS = 8_000;

export function SlowNotice({ activity }: { activity: React.RefObject<Activity> }) {
  const [text, setText] = React.useState<string | null>(null);
  React.useEffect(() => {
    let stop = false;
    let engineOk: boolean | null = null;
    let askedAt = 0;
    const timer = window.setInterval(() => {
      const a = activity.current;
      const quiet = Date.now() - a.at;
      const next = slowNotice(quiet, a.step, engineOk);
      if (next === null) engineOk = null;
      else if (Date.now() - askedAt >= 10_000) {
        askedAt = Date.now();
        fetch("/api/ping", { signal: AbortSignal.timeout(PING_TIMEOUT_MS) })
          .then((r) => { if (!stop) engineOk = r.ok || r.status === 404; })
          .catch(() => { if (!stop) engineOk = false; });
      }
      setText(next);
    }, 1000);
    return () => { stop = true; window.clearInterval(timer); };
  }, [activity]);
  return (
    <p role="status" className="text-muted-foreground mb-1 px-2 text-xs empty:hidden">{text}</p>
  );
}

export interface Clarify { question: string; options: { id: string; label: string; value: string }[] }

export function ClarifyChoices({ ask, disabled, onPick }: { ask: Clarify; disabled?: boolean; onPick: (o: Clarify["options"][number]) => void }) {
  return (
    <div role="group" aria-label={ask.question} className="flex flex-wrap gap-2">
      {ask.options.map((o) => (
        <Button key={o.id} type="button" variant="outline" size="sm" className="h-auto max-w-full py-1.5 text-left whitespace-normal" disabled={disabled} onClick={() => onPick(o)}>
          {o.label}
        </Button>
      ))}
    </div>
  );
}
