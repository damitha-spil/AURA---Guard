// Read-only diff viewer. All repository text is rendered as React text, never as HTML.
import * as React from "react";
import { ChevronDown, ChevronRight, Copy } from "lucide-react";
import { toast } from "sonner";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { apiGet } from "@/lib/api";
import { isTestFile, useViewedMarks, viewedMark } from "@/lib/diff-review";
import { DiffFileTree } from "@/components/app/diff-tree";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { parsePatch, splitRows, type DiffLine } from "@/lib/diff";
import { LARGE_FILE_LINES, updateDiffPrefs, useDiffPrefs } from "@/lib/diff-prefs";
import type { DiffFile, RepoDiff } from "@/lib/repos";
import { cn } from "@/lib/utils";

/** Side by side needs two readable columns; below this width the viewer stacks. */
const SPLIT_MIN_WIDTH = 640;
/** Most lines drawn for one file before asking, so a huge patch cannot freeze the window. */
const LINE_CAP = 2000;

export function Counts({ additions, deletions }: { additions: number | null; deletions: number | null }) {
  return (
    <span className="shrink-0 font-mono text-xs tabular-nums">
      <span className="diff-add-text">+{additions ?? "—"}</span> <span className="diff-del-text">-{deletions ?? "—"}</span>
    </span>
  );
}

const tint = (l: DiffLine | null) =>
  l?.kind === "add" ? "diff-add-line" : l?.kind === "del" ? "diff-del-line" : l?.kind === "hunk" ? "bg-muted text-muted-foreground" : l?.kind === "meta" ? "text-muted-foreground" : "";

const gutter = (l: DiffLine | null) => (l?.kind === "add" ? "diff-add-gutter" : l?.kind === "del" ? "diff-del-gutter" : "");

const Num = ({ n, line }: { n: number | null; line: DiffLine | null }) => (
  <span className={cn("text-muted-foreground w-10 shrink-0 pr-2 text-right select-none", gutter(line))}>{n ?? ""}</span>
);

/** The line's text, with the changed words picked out. The first character is the +/- marker. */
function Text({ line }: { line: DiffLine }) {
  const body = line.text || " ";
  if (!line.range) return <>{body}</>;
  const [from, to] = line.range;
  return (
    <>
      {body.slice(0, from)}
      <span className={line.kind === "add" ? "diff-add-word" : "diff-del-word"}>{body.slice(from, to)}</span>
      {body.slice(to)}
    </>
  );
}

function Cell({ line, side }: { line: DiffLine | null; side: "old" | "new" }) {
  return (
    <div className={cn("flex min-w-0", tint(line), !line && "bg-muted/40")}>
      <Num n={line ? (side === "old" ? line.oldNo : line.newNo) : null} line={line} />
      <code className="min-w-0 flex-1">{line ? <Text line={line} /> : " "}</code>
    </div>
  );
}

function Patch({ patch, split }: { patch: string; split: boolean }) {
  const lines = React.useMemo(() => parsePatch(patch), [patch]);
  const [all, setAll] = React.useState(false);
  const shown = all ? lines : lines.slice(0, LINE_CAP);
  return (
    <>
      <pre className="diff-scroll overflow-x-auto py-1 font-mono text-xs">
        {split ? (
          // Both columns must stay in view, so side by side always wraps.
          <div className="break-all whitespace-pre-wrap">
            {splitRows(shown).map((r, i) =>
              "full" in r ? (
                <div key={i} className={cn("px-2", tint(r.full))}>
                  <code>{r.full.text}</code>
                </div>
              ) : (
                <div key={i} className="grid grid-cols-2 divide-x">
                  <Cell line={r.left} side="old" />
                  <Cell line={r.right} side="new" />
                </div>
              ),
            )}
          </div>
        ) : (
          <div className="diff-lines">
            {shown.map((l, i) => (
              <div key={i} className={cn("flex", tint(l))}>
                <Num n={l.oldNo} line={l} />
                <Num n={l.newNo} line={l} />
                <code className="min-w-0 flex-1 pr-2"><Text line={l} /></code>
              </div>
            ))}
          </div>
        )}
      </pre>
      {shown.length < lines.length && (
        <Button variant="ghost" size="sm" className="m-1" onClick={() => setAll(true)}>
          Show all {lines.length} lines
        </Button>
      )}
    </>
  );
}

export const fileAnchor = (path: string) => `diff-file-${path}`;

async function copyPath(path: string) {
  try {
    await navigator.clipboard.writeText(path);
    toast.success("Path copied");
  } catch {
    toast.error("Could not copy");
  }
}

/** A file left out only because the whole diff was big is loaded by itself when opened. */
const LEFT_OUT = "left out: the diff is too large";

function useOwnPatch(file: DiffFile, open: boolean, fileUrl: ((path: string) => string) | undefined, whole: boolean) {
  const [state, setState] = React.useState<{ patch?: string; error?: string; loading?: boolean; whole?: boolean }>({});
  const needed = open && !!fileUrl && (whole || file.withheld === LEFT_OUT);
  React.useEffect(() => {
    if (!needed || state.loading || (state.whole === whole && (state.patch || state.error))) return;
    setState({ loading: true, whole });
    void apiGet<RepoDiff>(`${fileUrl!(file.path)}${whole ? "&whole=1" : ""}`).then((r) => {
      const one = r.ok ? r.data.files?.find((f) => f.path === file.path) : undefined;
      setState(one?.patch ? { patch: one.patch, whole } : { error: one?.withheld ? String(one.withheld) : r.error || "Could not load this file's changes.", whole });
    });
  }, [needed, whole, file.path, fileUrl, state.patch, state.error, state.loading, state.whole]);
  return needed ? state : null;
}

function FileCard({ file, open, onToggle, split, viewed, onViewed, fileUrl }: { file: DiffFile; open: boolean; onToggle: () => void; split: boolean; viewed: boolean; onViewed: ((v: boolean) => void) | null; fileUrl?: (path: string) => string }) {
  const [whole, setWhole] = React.useState(false);
  const own = useOwnPatch(file, open, fileUrl, whole);
  return (
    <div id={fileAnchor(file.path)} className="min-w-0 overflow-hidden rounded-2xl border">
      <div className="bg-muted/60 flex items-center gap-1 pr-2">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          className="focus-visible:ring-ring/50 flex min-w-0 flex-1 items-center gap-2 px-3 py-2 text-left outline-none focus-visible:ring-[3px] focus-visible:ring-inset"
        >
          {open ? <ChevronDown className="size-4 shrink-0" /> : <ChevronRight className="size-4 shrink-0" />}
          <span className="min-w-0 flex-1 font-mono text-xs break-all">{file.path}</span>
          <Badge variant="outline">{file.status}</Badge>
          <Counts additions={file.additions} deletions={file.deletions} />
        </button>
        {fileUrl && !file.withheld?.toString().includes("secret") && file.status !== "deleted" && (
          <Button variant={whole ? "secondary" : "ghost"} size="sm" className="h-7 shrink-0 text-xs" aria-pressed={whole} title="Show every line of the file, with the changes marked"
            onClick={() => { setWhole((w) => !w); if (!open) onToggle(); }}>
            {whole ? "Changes only" : "Whole file"}
          </Button>
        )}
        <Button variant="ghost" size="icon" className="size-7 shrink-0" aria-label={`Copy the path ${file.path}`} title="Copy path" onClick={() => copyPath(file.path)}>
          <Copy />
        </Button>
        {onViewed && (
          <Label className="flex shrink-0 items-center gap-1.5 text-xs">
            <Checkbox checked={viewed} onCheckedChange={(v) => onViewed(v === true)} />
            Viewed
          </Label>
        )}
      </div>
      {open &&
        (own ? (
          own.patch ? <Patch patch={own.patch} split={split} /> : <p className="text-muted-foreground p-3 text-xs">{own.error ?? "Loading this file's changes..."}</p>
        ) : file.withheld ? (
          <p className="text-muted-foreground p-3 text-xs">
            {typeof file.withheld === "string" ? file.withheld : "The content of this file is withheld."}
          </p>
        ) : file.patch ? (
          <Patch patch={file.patch} split={split} />
        ) : (
          <p className="text-muted-foreground p-3 text-xs">No text changes to show.</p>
        ))}
    </div>
  );
}

/** `fileUrl` gives the address of one file's diff, used for files left out of a big diff. */
export function DiffView({ diff, focus, fileUrl }: { diff: RepoDiff; focus: { path: string; n: number } | null; fileUrl?: (path: string) => string }) {
  const prefs = useDiffPrefs();
  const box = React.useRef<HTMLDivElement>(null);
  const [wide, setWide] = React.useState(true);
  // Files the person opened or closed by hand; the rest follow the setting.
  const [overrides, setOverrides] = React.useState<Record<string, boolean>>({});

  React.useEffect(() => {
    const el = box.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setWide(entry.contentRect.width >= SPLIT_MIN_WIDTH));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const [filter, setFilter] = React.useState("");
  const marks = useViewedMarks();
  const isViewed = (f: DiffFile) => {
    const m = viewedMark(f);
    return m !== null && marks.has(m);
  };
  const wanted = filter.trim().toLowerCase();
  const files = diff.files.filter((f) => (!prefs.hideTests || !isTestFile(f.path)) && (!wanted || f.path.toLowerCase().includes(wanted)));
  const hidden = diff.files.length - files.length;
  const viewedCount = diff.files.filter(isViewed).length;

  React.useEffect(() => setOverrides({}), [prefs.files]);
  // A file opened from a finding must be shown, so the filters make way for it.
  React.useEffect(() => {
    if (!focus) return;
    setFilter("");
    if (isTestFile(focus.path)) updateDiffPrefs({ hideTests: false });
  }, [focus]);

  React.useEffect(() => {
    if (!focus) return;
    setOverrides((o) => ({ ...o, [focus.path]: true }));
    const t = window.setTimeout(() => document.getElementById(fileAnchor(focus.path))?.scrollIntoView({ block: "start" }), 0);
    return () => window.clearTimeout(t);
  }, [focus]);

  const isOpen = (f: DiffFile) =>
    overrides[f.path] ?? (!isViewed(f) && prefs.files === "expanded" && (f.patch?.split("\n").length ?? 0) <= LARGE_FILE_LINES);
  const setAll = (open: boolean) => setOverrides(Object.fromEntries(diff.files.map((f) => [f.path, open])));

  return (
    <div ref={box} data-diff-colors={prefs.colors} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <span>
          {diff.files.length} file{diff.files.length === 1 ? "" : "s"}
        </span>
        <Counts additions={diff.additions} deletions={diff.deletions} />
        <div role="group" aria-label="Diff layout" className="bg-muted flex gap-0.5 rounded-2xl p-[3px]">
          {(["stacked", "split"] as const).map((v) => (
            <button
              key={v}
              type="button"
              aria-pressed={prefs.layout === v}
              onClick={() => updateDiffPrefs({ layout: v })}
              className={cn(
                "focus-visible:ring-ring/50 rounded-xl px-2.5 py-0.5 text-xs font-medium outline-none focus-visible:ring-[3px]",
                prefs.layout === v ? "bg-background shadow-xs" : "text-muted-foreground",
              )}
            >
              {v === "stacked" ? "Stacked" : "Side by side"}
            </button>
          ))}
        </div>
        <div role="group" aria-label="Changed files list" className="bg-muted flex gap-0.5 rounded-2xl p-[3px]">
          {(["list", "tree"] as const).map((v) => (
            <button
              key={v}
              type="button"
              aria-pressed={prefs.fileList === v}
              onClick={() => updateDiffPrefs({ fileList: v })}
              className={cn(
                "focus-visible:ring-ring/50 rounded-xl px-2.5 py-0.5 text-xs font-medium outline-none focus-visible:ring-[3px]",
                prefs.fileList === v ? "bg-background shadow-xs" : "text-muted-foreground",
              )}
            >
              {v === "list" ? "List" : "Folders"}
            </button>
          ))}
        </div>
        <Label className="flex items-center gap-2 text-xs">
          <Switch checked={prefs.hideWhitespace} onCheckedChange={(hideWhitespace) => updateDiffPrefs({ hideWhitespace })} />
          Hide whitespace
        </Label>
        <Label className="flex items-center gap-2 text-xs">
          <Switch checked={prefs.hideTests} onCheckedChange={(hideTests) => updateDiffPrefs({ hideTests })} />
          Hide test files
        </Label>
        {viewedCount > 0 && (
          <span className="text-muted-foreground text-xs">
            {viewedCount} of {diff.files.length} viewed
          </span>
        )}
        <span className="ml-auto flex gap-1">
          <Button variant="ghost" size="sm" onClick={() => setAll(true)}>
            Expand all
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setAll(false)}>
            Collapse all
          </Button>
        </span>
      </div>
      {prefs.layout === "split" && !wide && <p className="text-muted-foreground text-xs">Too narrow for side by side, so lines are stacked.</p>}
      {diff.truncated && <p className="bg-muted rounded-2xl p-3 text-xs">This diff was cut short. Some changes are not shown.</p>}
      {diff.files.length === 0 && <p className="text-muted-foreground rounded-2xl border border-dashed p-6 text-center text-sm">No changes between these.</p>}
      {diff.files.length > 1 && (
        <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter files by path..." aria-label="Filter files by path" className="h-8" />
      )}
      {hidden > 0 && (
        <p role="status" className="text-muted-foreground text-xs">
          {hidden} file{hidden === 1 ? " is" : "s are"} hidden by the filter or by "Hide test files" (tests are told apart by name only).
        </p>
      )}
      {files.length > 1 && prefs.fileList === "tree" && (
        <DiffFileTree
          files={files}
          isViewed={(p) => {
            const f = files.find((x) => x.path === p);
            return f ? isViewed(f) : false;
          }}
          onPick={(p) => {
            setOverrides((o) => ({ ...o, [p]: true }));
            window.setTimeout(() => document.getElementById(fileAnchor(p))?.scrollIntoView({ block: "start" }), 0);
          }}
        />
      )}
      {files.length > 1 && prefs.fileList === "list" && (
        <ul className="max-h-56 overflow-y-auto rounded-2xl border p-1" aria-label="Changed files">
          {files.map((f) => (
            <li key={f.path}>
              <button
                type="button"
                onClick={() => {
                  setOverrides((o) => ({ ...o, [f.path]: true }));
                  window.setTimeout(() => document.getElementById(fileAnchor(f.path))?.scrollIntoView({ block: "start" }), 0);
                }}
                className="hover:bg-muted focus-visible:ring-ring/50 flex w-full items-center gap-2 rounded-xl px-2 py-1 text-left outline-none focus-visible:ring-[3px]"
              >
                <span className={cn("min-w-0 flex-1 truncate font-mono text-xs", isViewed(f) && "text-muted-foreground line-through")}>{f.path}</span>
                <Counts additions={f.additions} deletions={f.deletions} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {files.map((f) => {
        const mark = viewedMark(f);
        return (
          <FileCard
            key={f.path}
            file={f}
            open={isOpen(f)}
            onToggle={() => setOverrides((o) => ({ ...o, [f.path]: !isOpen(f) }))}
            split={prefs.layout === "split" && wide}
            viewed={isViewed(f)}
            {...(fileUrl ? { fileUrl } : {})}
            onViewed={
              mark === null
                ? null
                : (v) => {
                    marks.set(mark, v);
                    // Marking a file closes it; clearing the mark opens it again.
                    setOverrides((o) => ({ ...o, [f.path]: !v }));
                  }
            }
          />
        );
      })}
    </div>
  );
}
