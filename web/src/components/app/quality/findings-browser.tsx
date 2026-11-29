// A filtered, paged list of findings with a detail panel. Used by the Findings and Security tabs.
// The table pages the list, so several hundred findings stay usable.
import * as React from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { DataTable, SortHeader } from "@/components/app/data-table";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  ALL,
  CATEGORY_WORD,
  confidenceText,
  EMPTY_FILTERS,
  filterFindings,
  findingSources,
  SEVERITY_ORDER,
  SEVERITY_WORD,
  severityRank,
  STATUS_WORD,
  type Finding,
  type FindingFilters,
} from "@/lib/code-quality-types";
import { SeverityBadge, SourceBadge } from "@/components/app/quality/finding-badges";
import { FindingDetail } from "@/components/app/quality/finding-detail";

const PAGE_SIZE = 25;

function Filter({
  id,
  label,
  value,
  options,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  options: [string, string][];
  onChange: (v: string) => void;
}) {
  return (
    <div className="grid min-w-0 gap-1">
      <Label htmlFor={id} className="text-muted-foreground text-xs font-normal">
        {label}
      </Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id={id} className="w-40 max-w-full" size="sm">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL}>All</SelectItem>
          {options.map(([v, text]) => (
            <SelectItem key={v} value={v}>
              {text}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function columnsFor(open: (id: string) => void): ColumnDef<Finding, unknown>[] {
  return [
    {
      id: "severity",
      accessorFn: (f) => severityRank(f.severity),
      header: ({ column }) => <SortHeader column={column}>Severity</SortHeader>,
      cell: ({ row }) => <SeverityBadge severity={row.original.severity} />,
    },
    {
      id: "finding",
      accessorFn: (f) => `${f.title} ${f.file ?? ""}`,
      header: "Finding",
      cell: ({ row }) => {
        const f = row.original;
        return (
          <div className="grid w-52 min-w-0 justify-items-start gap-1 whitespace-normal lg:w-64">
            <button
              type="button"
              className="focus-visible:ring-ring/50 rounded-sm text-left font-medium break-words underline-offset-4 hover:underline focus-visible:ring-[3px] focus-visible:outline-none"
              onClick={(e) => {
                e.stopPropagation();
                open(f.id);
              }}
            >
              {f.title}
            </button>
            {f.file && (
              <span className="text-muted-foreground font-mono text-xs break-all">
                {f.file}
                {f.line ? `:${f.line}` : ""}
              </span>
            )}
            <SourceBadge finding={f} />
            {/* Category sits here, not in its own column, so Status stays visible in a narrow window. */}
            <span className="text-muted-foreground text-xs">
              {CATEGORY_WORD[f.category]}. {confidenceText(f.confidence)}.
            </span>
          </div>
        );
      },
    },
    {
      id: "status",
      accessorFn: (f) => STATUS_WORD[f.status],
      header: ({ column }) => <SortHeader column={column}>Status</SortHeader>,
      cell: ({ row }) => `${STATUS_WORD[row.original.status]}${row.original.reopened ? " (came back)" : ""}`,
    },
  ];
}

export function FindingsBrowser({
  findings,
  idPrefix,
  emptyText,
  onChanged,
  onOpenDefects,
}: {
  findings: Finding[];
  /** Keeps filter control ids apart when two browsers exist. */
  idPrefix: string;
  /** Shown when the unfiltered list is empty. It must not claim the code is clean. */
  emptyText: string;
  onChanged: () => void;
  onOpenDefects: () => void;
}) {
  const [filters, setFilters] = React.useState<FindingFilters>(EMPTY_FILTERS);
  const [openId, setOpenId] = React.useState<string | null>(null);
  // Memoised: the table goes back to page 1 whenever it is given a new list.
  const shown = React.useMemo(
    () => filterFindings(findings, filters).sort((a, b) => severityRank(a.severity) - severityRank(b.severity)),
    [findings, filters],
  );
  const columns = React.useMemo(() => columnsFor(setOpenId), []);
  const set = (key: keyof FindingFilters) => (v: string) => setFilters((prev) => ({ ...prev, [key]: v }));
  const open = findings.find((f) => f.id === openId) ?? null;

  if (findings.length === 0) return <p className="text-muted-foreground rounded-xl border border-dashed p-4 text-sm">{emptyText}</p>;

  return (
    <div className="grid min-w-0 grid-cols-1 gap-3">
      <div className="flex flex-wrap items-end gap-2" role="group" aria-label="Filter findings">
        <Filter id={`${idPrefix}-sev`} label="Severity" value={filters.severity} onChange={set("severity")} options={SEVERITY_ORDER.map((s) => [s, SEVERITY_WORD[s]])} />
        <Filter id={`${idPrefix}-status`} label="Status" value={filters.status} onChange={set("status")} options={Object.entries(STATUS_WORD)} />
        <Filter id={`${idPrefix}-cat`} label="Category" value={filters.category} onChange={set("category")} options={Object.entries(CATEGORY_WORD)} />
        <Filter id={`${idPrefix}-source`} label="Source" value={filters.source} onChange={set("source")} options={findingSources(findings).map((s) => [s, s])} />
        <Filter
          id={`${idPrefix}-kind`}
          label="Tool or AI"
          value={filters.kind}
          onChange={set("kind")}
          options={[
            ["tool", "Tool"],
            ["model", "AI review"],
          ]}
        />
        <Button type="button" variant="ghost" size="sm" onClick={() => setFilters(EMPTY_FILTERS)}>
          Clear filters
        </Button>
      </div>
      <p role="status" className="text-muted-foreground text-xs">
        Showing {shown.length} of {findings.length}.
      </p>
      <DataTable
        columns={columns}
        data={shown}
        pageSize={PAGE_SIZE}
        filterPlaceholder="Search title or file"
        empty="No finding matches these filters."
        onRowClick={(f) => setOpenId(f.id)}
      />
      <FindingDetail finding={open} onClose={() => setOpenId(null)} onChanged={onChanged} onOpenDefects={onOpenDefects} />
    </div>
  );
}
