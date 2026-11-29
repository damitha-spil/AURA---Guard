// Overview: hotspots, the detected stack, and the figures of the latest scan. Partial sections are marked partial.
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  findingCountsState,
  hasApproximateLanguages,
  HOTSPOT_RULE,
  isApproximateFile,
  percentText,
  sectionReasons,
  usableMetrics,
  worstFunctions,
  type ProfileItem,
  type QualitySnapshot,
} from "@/lib/code-quality-types";
import { Approx, Block, Figure, StatusBadge } from "@/components/app/quality/shared";

function Reasons({ list }: { list: string[] }) {
  return (
    <ul className="text-muted-foreground grid gap-0.5 text-xs">
      {list.map((n, i) => (
        <li key={i} className="break-words">
          {n}
        </li>
      ))}
    </ul>
  );
}

function ChurnList({ snapshot }: { snapshot: QualitySnapshot }) {
  const traj = snapshot.trajectory;
  const usable = traj.status === "measured" || traj.status === "partial" ? traj.value : null;
  const churn = usable?.churnHotspots.slice(0, 8) ?? [];
  return (
    <div className="grid min-w-0 gap-2">
      <h3 className="flex flex-wrap items-center gap-2 text-sm font-medium">
        Changed often
        <StatusBadge status={traj.status} />
      </h3>
      <p className="text-muted-foreground text-xs">{HOTSPOT_RULE}</p>
      {!usable ? (
        <Reasons list={sectionReasons(snapshot, traj)} />
      ) : (
        <>
          {traj.status === "partial" && <Reasons list={sectionReasons(snapshot, traj)} />}
          {churn.length === 0 ? (
            <p className="text-muted-foreground text-sm">No file reached that level in the {usable.commitsAnalyzed} commit(s) read.</p>
          ) : (
            <>
              <p className="text-muted-foreground text-xs">Commits read: {usable.commitsAnalyzed}.</p>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead scope="col">File</TableHead>
                    <TableHead scope="col" className="text-right">Commits</TableHead>
                    <TableHead scope="col" className="text-right">Fix-ups</TableHead>
                    <TableHead scope="col" className="text-right">Lines changed</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {churn.map((h) => (
                    <TableRow key={h.path}>
                      <TableCell className="font-mono text-xs break-all whitespace-normal">{h.path}</TableCell>
                      <TableCell className="text-right tabular-nums">{h.touches}</TableCell>
                      <TableCell className="text-right tabular-nums">{h.fixupCommits}</TableCell>
                      <TableCell className="text-right tabular-nums">{h.totalChurn}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </>
          )}
        </>
      )}
    </div>
  );
}

function ComplexList({ snapshot }: { snapshot: QualitySnapshot }) {
  const m = usableMetrics(snapshot);
  const fns = m ? worstFunctions(m.functions, 8) : [];
  const dups = m?.duplicates.slice(0, 5) ?? [];
  return (
    <>
      <div className="grid min-w-0 gap-2">
        <h3 className="flex flex-wrap items-center gap-2 text-sm font-medium">
          Most complex functions
          <Approx />
          <StatusBadge status={snapshot.metrics.status} />
        </h3>
        {!m ? (
          <Reasons list={sectionReasons(snapshot, snapshot.metrics)} />
        ) : fns.length === 0 ? (
          <p className="text-muted-foreground text-sm">No functions were found in the files that were measured.</p>
        ) : (
          <ul className="grid gap-1.5 text-sm">
            {fns.map((f) => (
              <li key={`${f.file}:${f.line}:${f.name}`} className="flex min-w-0 flex-wrap items-baseline gap-x-2 border-l-2 pl-3">
                <span className="font-mono text-xs font-medium break-all">{f.name}</span>
                <span className="text-muted-foreground text-xs break-all">
                  {f.file}:{f.line}
                </span>
                <span className="text-xs tabular-nums">
                  complexity {f.cyclomatic}, {f.lines} lines
                </span>
                {isApproximateFile(f.file) && <Approx />}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="grid min-w-0 gap-2">
        <h3 className="flex flex-wrap items-center gap-2 text-sm font-medium">
          Repeated code blocks
          <Approx />
          <StatusBadge status={snapshot.metrics.status} />
        </h3>
        {!m ? (
          <p className="text-muted-foreground text-sm">Not measured.</p>
        ) : dups.length === 0 ? (
          <p className="text-muted-foreground text-sm">No repeated block of the minimum length was found in the files that were measured.</p>
        ) : (
          <ul className="grid gap-1.5 text-sm">
            {dups.map((d) => (
              <li key={d.hash} className="grid min-w-0 gap-0.5 border-l-2 pl-3">
                <span className="flex flex-wrap items-center gap-2 tabular-nums">
                  {d.lines} lines in {d.places.length} places
                  {d.places.some((p) => isApproximateFile(p.file)) && <Approx />}
                </span>
                <span className="text-muted-foreground text-xs break-all">{d.places.map((p) => `${p.file}:${p.line}`).join(", ")}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}

export function HotspotsSection({ snapshot }: { snapshot: QualitySnapshot }) {
  return (
    <Block id="cq-hot-h" title="Hotspots">
      <ChurnList snapshot={snapshot} />
      <ComplexList snapshot={snapshot} />
    </Block>
  );
}

export function FiguresSection({ snapshot }: { snapshot: QualitySnapshot }) {
  const m = usableMetrics(snapshot);
  const partial = snapshot.metrics.status === "partial" && "not all code";
  const approximate = hasApproximateLanguages(snapshot);
  const counts = findingCountsState(snapshot);
  const f = counts === "none" ? null : snapshot.findings;
  const countPartial = counts === "partial" && "not every check ran";
  return (
    <Block id="cq-fig-h" title="Figures">
      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Figure label="Code lines measured" value={m ? m.codeLines : null} partial={partial} approximate={approximate} />
        <Figure label="Functions" value={m ? m.functionCount : null} partial={partial} approximate={approximate} />
        <Figure label="Functions over the complexity limit" value={m ? m.complexOver : null} partial={partial} approximate={approximate} />
        <Figure label="Repeated code" value={m && m.duplicatedPct !== null ? percentText(m.duplicatedPct) : null} partial={partial} approximate={approximate} />
        <Figure label="Open findings" value={f ? f.open : null} partial={countPartial} />
        <Figure label="Findings in total" value={f ? f.total : null} partial={countPartial} />
        <Figure label="New in this scan" value={f ? f.added : null} partial={countPartial} />
        <Figure label="Fixed in this scan" value={f ? f.fixed : null} partial={countPartial} />
      </dl>
      {m && <Reasons list={m.notes} />}
      <p className="text-muted-foreground text-xs">
        Code figures come from a small lexer, not a compiler. Figures for Rust and C# in particular are approximate. The counts are not combined into a score.
      </p>
    </Block>
  );
}

function StackGroup({ title, items, none }: { title: string; items: ProfileItem[]; none: string }) {
  return (
    <div className="grid min-w-0 content-start gap-1">
      <h3 className="text-muted-foreground text-xs font-medium">{title}</h3>
      {items.length === 0 ? (
        <p className="text-muted-foreground text-sm">{none}</p>
      ) : (
        <ul className="flex flex-wrap gap-1.5">
          {items.map((i) => (
            <li key={i.name}>
              <Badge variant="secondary" title={i.evidence.join(", ")}>
                {i.name}
              </Badge>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function StackSection({ snapshot }: { snapshot: QualitySnapshot }) {
  const section = snapshot.profile;
  const p = section.status === "measured" || section.status === "partial" ? section.value : null;
  const none = section.status === "measured" ? "None detected." : "None found in the part that was read.";
  return (
    <Block id="cq-stack-h" title="Detected stack" badges={<StatusBadge status={section.status} />}>
      {!p ? (
        <Reasons list={sectionReasons(snapshot, section)} />
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          <div className="grid content-start gap-1">
            <h3 className="text-muted-foreground text-xs font-medium">Languages (files)</h3>
            <p className="text-sm">{p.languages.length === 0 ? none : p.languages.map((l) => `${l.name} (${l.files})`).join(", ")}</p>
          </div>
          <StackGroup title="Frameworks" items={p.frameworks} none={none} />
          <StackGroup title="Package managers" items={p.packageManagers} none={none} />
          <StackGroup title="Build tools" items={p.buildTools} none={none} />
          <StackGroup title="Test tools" items={p.testTools} none={none} />
          <StackGroup title="Linters" items={p.linters} none={none} />
          <StackGroup title="CI" items={p.ci} none={none} />
        </div>
      )}
      <p className="text-muted-foreground text-xs">Read from manifests and config files. No project script or test was run.</p>
    </Block>
  );
}
