// Refactor tab of Code Quality: complex functions, long functions and duplicated blocks from the latest saved scan.
// Everything here is approximate and read-only. Suggested diffs come from a CLI command the user runs; the screen
// has no button that applies anything, and no button that asks a model.
import * as React from "react";
import { Copy } from "lucide-react";
import { toast } from "sonner";
import { Approx, Block, LoadProblem, StatusBadge, scanTakenText } from "@/components/app/quality/shared";
import { Button } from "@/components/ui/button";
import { percentText, sectionReasons, type QualitySnapshot } from "@/lib/code-quality-types";
import type { QualityData } from "@/components/app/quality/use-quality-data";
import {
  COMPLEX_OVER,
  LONG_OVER,
  cappedText,
  emptyListText,
  firstCandidatePath,
  refactorCommand,
  refactorView,
  type RefactorView,
} from "@/components/app/quality/refactor-model";

async function copyText(text: string, what: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(`${what} copied`);
  } catch {
    toast.error("Could not copy.");
  }
}

function CopyButton({ text, label }: { text: string; label: string }) {
  return (
    <Button type="button" variant="outline" size="sm" aria-label={label} onClick={() => void copyText(text, label)}>
      <Copy aria-hidden="true" />
      Copy
    </Button>
  );
}

function Why({ title, list }: { title: string; list: string[] }) {
  if (list.length === 0) return null;
  return (
    <div className="grid gap-1 text-sm">
      <p className="font-medium">{title}</p>
      <ul className="text-muted-foreground list-disc pl-5">
        {list.map((r, i) => (
          <li key={i}>{r}</li>
        ))}
      </ul>
    </div>
  );
}

function Empty({ text }: { text: string }) {
  return <p className="text-muted-foreground text-sm">{text}</p>;
}

export function RefactorPage({ data }: { data: QualityData }) {
  const latest = data.latest;
  if (latest.kind !== "ready") return <LoadProblem state={latest} what="The latest scan" />;
  return <RefactorBody snapshot={latest.value} />;
}

function RefactorBody({ snapshot }: { snapshot: QualitySnapshot }) {
  const section = snapshot.metrics;
  const v: RefactorView = refactorView(section);
  const reasons = v.usable && section.status !== "partial" ? [] : sectionReasons(snapshot, section);
  const capped = cappedText(v);
  const command = refactorCommand(snapshot.repoId, firstCandidatePath(v));

  return (
    <div className="grid min-w-0 gap-6">
      <Block id="rf-intro-h" title="Refactor candidates" badges={<><Approx /><StatusBadge status={section.status} /></>}>
        <p className="text-muted-foreground text-sm">
          {scanTakenText(snapshot.createdAt, snapshot.commitSha, snapshot.worktree)} The figures come from REO's own line counter. They are approximate: a small
          lexer, not a compiler. A row is a place to look at, not a defect. Nothing on this tab changes code.
        </p>
        {!v.usable && <Why title="Why it is not measured" list={reasons} />}
        {v.usable && section.status === "partial" && <Why title="Why it is only partly measured" list={reasons} />}
      </Block>

      <Block id="rf-complex-h" title="Complex functions" badges={<><Approx /><span className="text-muted-foreground text-xs font-normal">cyclomatic complexity over {COMPLEX_OVER}</span></>}>
        {!v.usable ? (
          <Empty text="Not measured." />
        ) : (
          <>
            <p className="text-sm tabular-nums">
              {v.complexCount} over the limit in the measured files. The saved list shows {v.complex.length}.
            </p>
            {v.complex.length === 0 ? (
              <Empty text={emptyListText("Complex functions", v, section.status, v.complexCount)} />
            ) : (
              <ul className="grid gap-1.5 text-sm">
                {v.complex.map((f) => (
                  <li key={`${f.file}:${f.line}:${f.name}`} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-l-2 pl-3">
                    <span className="font-mono text-xs font-medium break-all">{f.name}</span>
                    <span className="text-muted-foreground text-xs break-all">
                      {f.file}:{f.line}
                    </span>
                    <span className="text-xs tabular-nums">
                      complexity {f.cyclomatic}, {f.lines} lines
                    </span>
                    <CopyButton text={refactorCommand(snapshot.repoId, f.file)} label={`Copy CLI command for ${f.file}`} />
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </Block>

      <Block id="rf-long-h" title="Long functions" badges={<><Approx /><span className="text-muted-foreground text-xs font-normal">over {LONG_OVER} lines</span></>}>
        {!v.usable ? (
          <Empty text="Not measured." />
        ) : (
          <>
            <p className="text-sm tabular-nums">
              {v.longCount} over {LONG_OVER} lines in the measured files. The saved list shows {v.long.length}.
            </p>
            {v.long.length === 0 ? (
              <Empty text={emptyListText("Long functions", v, section.status, v.longCount)} />
            ) : (
              <ul className="grid gap-1.5 text-sm">
                {v.long.map((f) => (
                  <li key={`${f.file}:${f.line}:${f.name}`} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-l-2 pl-3">
                    <span className="font-mono text-xs font-medium break-all">{f.name}</span>
                    <span className="text-muted-foreground text-xs break-all">
                      {f.file}:{f.line}
                    </span>
                    <span className="text-xs tabular-nums">
                      {f.lines} lines, complexity {f.cyclomatic}
                    </span>
                    <CopyButton text={refactorCommand(snapshot.repoId, f.file)} label={`Copy CLI command for ${f.file}`} />
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </Block>

      <Block id="rf-dup-h" title="Duplicated blocks" badges={<Approx />}>
        {!v.usable ? (
          <Empty text="Not measured." />
        ) : (
          <>
            <p className="text-sm tabular-nums">
              {v.duplicatedLines} duplicated code lines ({percentText(v.duplicatedPct)} of measured code lines). Exact matches of at least 10 lines.
            </p>
            {v.duplicates.length === 0 ? (
              <Empty text={emptyListText("Duplicated blocks", v, section.status, v.duplicatedLines)} />
            ) : (
              <ul className="grid gap-1.5 text-sm">
                {v.duplicates.map((d) => (
                  <li key={d.hash} className="flex min-w-0 flex-wrap items-start gap-x-3 gap-y-1 border-l-2 pl-3">
                    <span className="grid min-w-0 flex-1 gap-0.5">
                      <span className="tabular-nums">
                        {d.lines} lines in {d.places.length} places
                      </span>
                      <span className="text-muted-foreground text-xs break-all">{d.places.map((p) => `${p.file}:${p.line}`).join(", ")}</span>
                    </span>
                    {d.places[0] && (
                      <CopyButton text={refactorCommand(snapshot.repoId, d.places[0].file)} label={`Copy CLI command for ${d.places[0].file}`} />
                    )}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </Block>

      {capped && <p className="text-muted-foreground text-xs">{capped}</p>}

      <Block id="rf-diff-h" title="Refactor suggestions as diffs" badges={<Approx />}>
        <p className="text-muted-foreground text-sm">
          REO's server has no route for refactor suggestions, so this screen cannot ask for one. Run the command below in a terminal in the REO
          folder. It reads the file at the repository's HEAD commit, not at this scan. It calls the configured model unless --no-model is added. It
          writes a report file and tests each patch in a scratch copy. It does not change your checkout, and nothing is applied from this screen.
        </p>
        <div className="bg-muted/40 flex min-w-0 flex-wrap items-center gap-2 rounded-xl border p-3">
          <code className="min-w-0 flex-1 font-mono text-xs break-all">{command}</code>
          <CopyButton text={command} label="Copy refactor command" />
        </div>
      </Block>
    </div>
  );
}
