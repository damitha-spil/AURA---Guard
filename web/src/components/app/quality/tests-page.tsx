// Tests and Coverage tab: imported coverage, test tools found, QA results and mutation testing (not run).
import type { ColumnDef } from "@tanstack/react-table";
import { FlaskConical } from "lucide-react";
import { DataTable, SortHeader } from "@/components/app/data-table";
import { Button } from "@/components/ui/button";
import {
  COVERAGE_PICKUP,
  MUTATION_NOTE,
  percentText,
  sectionReasons,
  type CoverageFile,
  type QualitySnapshot,
} from "@/lib/code-quality-types";
import { Block, Figure, LoadProblem, StateBadge, StatusBadge } from "@/components/app/quality/shared";
import type { QualityData } from "@/components/app/quality/use-quality-data";

const fileColumns: ColumnDef<CoverageFile, unknown>[] = [
  {
    id: "file",
    accessorFn: (f) => f.file,
    header: "File",
    cell: ({ row }) => <div className="w-36 font-mono text-xs break-all whitespace-normal lg:w-72">{row.original.file}</div>,
  },
  { id: "pct", accessorFn: (f) => f.pct, header: ({ column }) => <SortHeader column={column}>Lines covered</SortHeader>, cell: ({ row }) => percentText(row.original.pct) },
  { id: "count", accessorFn: (f) => f.found, header: ({ column }) => <SortHeader column={column}>Hit of found</SortHeader>, cell: ({ row }) => `${row.original.hit} of ${row.original.found}` },
];

function Lines({ list }: { list: readonly string[] }) {
  return (
    <ul className="text-muted-foreground grid list-disc gap-1 pl-5 text-sm">
      {list.map((n, i) => (
        <li key={i} className="break-words">
          {n}
        </li>
      ))}
    </ul>
  );
}

function Coverage({ snapshot }: { snapshot: QualitySnapshot }) {
  const section = snapshot.coverage;
  const value = (section.status === "measured" || section.status === "partial") && section.value ? section.value : null;
  const partial = section.status === "partial" && "not all data was read";
  return (
    <Block id="cq-cov-h" title="Test coverage" badges={<StatusBadge status={section.status} />}>
      {!value ? (
        <>
          <p className="text-sm">Coverage is not measured for this scan. It is not 0%.</p>
          <Lines list={sectionReasons(snapshot, section)} />
        </>
      ) : (
        <>
          {section.status === "partial" && <Lines list={sectionReasons(snapshot, section)} />}
          <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Figure label="Lines covered" value={value.pct === null ? null : percentText(value.pct)} partial={partial} />
            <Figure label="Lines hit" value={value.linesHit} partial={partial} />
            <Figure label="Lines in the reports" value={value.linesFound} partial={partial} />
          </dl>
          {value.pct === null && <p className="text-muted-foreground text-sm">No total percentage is given because the reports were not read cleanly.</p>}
          <p className="text-muted-foreground text-xs">
            These figures come from reports found in the scanned files. REO did not make them and does not check that they match this code.
          </p>
          <h3 className="text-sm font-medium">Per file, least covered first</h3>
          <DataTable columns={fileColumns} data={value.files} pageSize={15} filterPlaceholder="Search files" empty="No file matches." />
          {value.notes.length > 0 && <Lines list={value.notes} />}
        </>
      )}
      <div className="grid gap-1 rounded-lg border p-3">
        <h3 className="text-sm font-medium">How a coverage report is picked up</h3>
        <Lines list={COVERAGE_PICKUP} />
      </div>
    </Block>
  );
}

function TestTools({ snapshot }: { snapshot: QualitySnapshot }) {
  const section = snapshot.profile;
  const tools = (section.status === "measured" || section.status === "partial") && section.value ? section.value.testTools : null;
  return (
    <Block id="cq-tools-h" title="Test tools found" badges={<StatusBadge status={section.status} />}>
      {tools === null ? (
        <Lines list={sectionReasons(snapshot, section)} />
      ) : tools.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          {section.status === "measured" ? "No test tool was detected from the manifests and config files." : "No test tool was found in the part that was read."}
        </p>
      ) : (
        <ul className="grid gap-1.5 text-sm">
          {tools.map((t) => (
            <li key={t.name} className="grid min-w-0 gap-0.5 border-l-2 pl-3">
              <span className="font-medium">{t.name}</span>
              <span className="text-muted-foreground text-xs break-all">Seen in: {t.evidence.join(", ")}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="text-muted-foreground text-xs">Found by reading files. No test was run, so this says nothing about whether tests pass.</p>
    </Block>
  );
}

export function TestsPage({ data, onOpenQaLab }: { data: QualityData; onOpenQaLab: () => void }) {
  return (
    <div className="grid min-w-0 grid-cols-1 gap-6">
      {data.latest.kind === "ready" ? (
        <>
          <Coverage snapshot={data.latest.value} />
          <TestTools snapshot={data.latest.value} />
        </>
      ) : (
        <LoadProblem state={data.latest} what="The latest scan" />
      )}
      <Block id="cq-mut-h" title="Mutation testing" badges={<StateBadge state="not_measured" label="Not run" />}>
        <p className="text-muted-foreground text-sm">{MUTATION_NOTE}</p>
      </Block>
      <Block id="cq-qa-h" title="QA results">
        <p className="text-muted-foreground text-sm">QA runs are kept in QA Lab. They are not part of this scan or its gate.</p>
        <div>
          <Button type="button" variant="outline" onClick={onOpenQaLab}>
            <FlaskConical aria-hidden="true" />
            Open QA Lab
          </Button>
        </div>
      </Block>
    </div>
  );
}
