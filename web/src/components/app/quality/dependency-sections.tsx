// Packages and licences from the lock files. A licence that was not read is never shown as fine.
import * as React from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { DataTable, SortHeader } from "@/components/app/data-table";
import {
  licenceReviewRows,
  licenceText,
  sectionReasons,
  type LicenceReviewRow,
  type PackageEntry,
  type QualitySnapshot,
} from "@/lib/code-quality-types";
import { Block, Figure, StateBadge, StatusBadge } from "@/components/app/quality/shared";

function Licence({ licence }: { licence: string | null }) {
  return licence && licence.trim() ? (
    <span className="whitespace-normal break-words">{licence}</span>
  ) : (
    <StateBadge state="not_measured" label={licenceText(licence)} />
  );
}

const packageColumns: ColumnDef<PackageEntry, unknown>[] = [
  {
    id: "name",
    accessorFn: (p) => p.name,
    header: ({ column }) => <SortHeader column={column}>Package</SortHeader>,
    cell: ({ row }) => <div className="w-28 font-mono text-xs break-all whitespace-normal lg:w-56">{row.original.name}</div>,
  },
  { id: "version", accessorFn: (p) => p.version, header: "Version", cell: ({ row }) => row.original.version },
  { id: "licence", accessorFn: (p) => licenceText(p.licence), header: "Licence", cell: ({ row }) => <Licence licence={row.original.licence} /> },
  {
    id: "kind",
    accessorFn: (p) => `${p.ecosystem} ${p.dev === null ? "use unknown" : p.dev ? "development" : "production"}`,
    header: "Kind",
    cell: ({ row }) => (
      <div className="w-24 whitespace-normal lg:w-auto">
        {row.original.ecosystem}, {row.original.dev === null ? "use unknown" : row.original.dev ? "development" : "production"}
      </div>
    ),
  },
];

const reviewColumns: ColumnDef<LicenceReviewRow, unknown>[] = [
  {
    id: "name",
    accessorFn: (r) => `${r.pkg.name} ${r.pkg.version}`,
    header: "Package",
    cell: ({ row }) => (
      <div className="w-32 font-mono text-xs break-all whitespace-normal lg:w-56">
        {row.original.pkg.name} {row.original.pkg.version}
      </div>
    ),
  },
  { id: "licence", accessorFn: (r) => licenceText(r.pkg.licence), header: "Licence", cell: ({ row }) => <Licence licence={row.original.pkg.licence} /> },
  {
    id: "why",
    accessorFn: (r) => r.why,
    header: "Why",
    cell: ({ row }) => (
      <span className="whitespace-normal">{row.original.why === "unknown" ? "No licence was read" : "Flagged by REO's licence rule"}</span>
    ),
  },
];

export function PackagesSections({ snapshot }: { snapshot: QualitySnapshot }) {
  const section = snapshot.packages;
  const value = (section.status === "measured" || section.status === "partial") && section.value ? section.value : null;
  const review = React.useMemo(() => (value ? licenceReviewRows(value) : []), [value]);
  const reasons = section.status !== "measured" && (
    <ul className="text-muted-foreground grid gap-0.5 text-xs">
      {sectionReasons(snapshot, section).map((n, i) => (
        <li key={i} className="break-words">
          {n}
        </li>
      ))}
    </ul>
  );
  const partial = section.status === "partial" && "some lock files or code not read";

  return (
    <>
      <Block id="cq-pkg-h" title="Packages" badges={<StatusBadge status={section.status} />}>
        {reasons}
        {value ? (
          <DataTable columns={packageColumns} data={value.packages} pageSize={15} filterPlaceholder="Search packages" empty="No package matches." />
        ) : (
          <p className="text-muted-foreground text-sm">Packages were not measured, so there is no list and no count.</p>
        )}
      </Block>
      <Block id="cq-lic-h" title="Licences" badges={<StatusBadge status={section.status} />}>
        {!value ? (
          <p className="text-muted-foreground text-sm">Licences were not measured.</p>
        ) : (
          <>
            <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <Figure label="Packages with a licence read" value={value.licences.known} partial={partial} />
              <Figure label="Unknown licence" value={value.licences.unknown} partial={partial} />
              <Figure label="Needs a person to look" value={review.length} partial={partial} />
            </dl>
            {value.licences.byLicence.length > 0 && (
              <p className="text-sm break-words">
                Licences read: {value.licences.byLicence.map((l) => `${l.licence} (${l.count})`).join(", ")}.
              </p>
            )}
            <h3 className="text-sm font-medium">Needs a person to look</h3>
            {review.length === 0 ? (
              <p className="text-muted-foreground text-sm">Nothing in the packages that were read is on this list.</p>
            ) : (
              <DataTable columns={reviewColumns} data={review} pageSize={10} filterPlaceholder="Search this list" empty="No package matches." />
            )}
            <p className="text-muted-foreground text-xs">
              A licence that is not on this list is not approved by REO. This is a simple rule over the licence text, not legal advice. Some lock file formats
              carry no licence at all.
            </p>
          </>
        )}
      </Block>
    </>
  );
}
