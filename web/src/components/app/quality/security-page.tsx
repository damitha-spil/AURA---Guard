// Security and Dependencies tab: security checks and findings, packages, licences and the SBOM.
import * as React from "react";
import { securityFindings, type QualitySnapshot } from "@/lib/code-quality-types";
import { Block, LoadProblem, StatusBadge } from "@/components/app/quality/shared";
import { FindingsGate } from "@/components/app/quality/findings-page";
import { FindingsBrowser } from "@/components/app/quality/findings-browser";
import { PackagesSections } from "@/components/app/quality/dependency-sections";
import { SbomDownload } from "@/components/app/quality/sbom-download";
import type { QualityData } from "@/components/app/quality/use-quality-data";

/** The checks that look for security or dependency problems. */
const SECURITY_CHECKS: readonly string[] = ["semgrep", "dependency-cves", "gitleaks-history", "ast-grep"];

function SecurityChecks({ snapshot }: { snapshot: QualitySnapshot }) {
  return (
    <ul className="grid gap-2">
      {SECURITY_CHECKS.map((id) => {
        const a = snapshot.adapters.find((x) => x.id === id);
        return (
          <li key={id} className="grid min-w-0 gap-1 rounded-lg border p-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-xs font-medium">{id}</span>
              <StatusBadge status={a?.status ?? "not_measured"} />
              {a && a.status === "measured" && <span className="text-muted-foreground text-xs">{a.findings} reported by this run</span>}
              {a && a.status === "partial" && <span className="text-muted-foreground text-xs">{a.findings} reported so far (partial)</span>}
            </div>
            {(a ? a.notes : ["Not part of this scan."]).map((n, i) => (
              <span key={i} className="text-muted-foreground text-xs break-words">
                {n}
              </span>
            ))}
          </li>
        );
      })}
    </ul>
  );
}

export function SecurityPage({
  repoId,
  branch,
  data,
  onChanged,
  onOpenDefects,
}: {
  repoId: string;
  branch: string;
  data: QualityData;
  onChanged: () => void;
  onOpenDefects: () => void;
}) {
  const latest = data.latest.kind === "ready" ? data.latest.value : null;
  const list = React.useMemo(() => (data.findings.kind === "ready" ? securityFindings(data.findings.value) : []), [data.findings]);
  return (
    <div className="grid min-w-0 grid-cols-1 gap-6">
      {latest && (
        <Block id="cq-sec-checks-h" title="Security checks in the latest scan">
          <SecurityChecks snapshot={latest} />
        </Block>
      )}
      <Block id="cq-sec-find-h" title="Security and dependency findings">
        <FindingsGate data={data}>
          {() => (
            <FindingsBrowser
              findings={list}
              idPrefix="cq-sec"
              emptyText="No security or dependency finding is saved for this branch. Check above which checks ran: a check that did not run proves nothing."
              onChanged={onChanged}
              onOpenDefects={onOpenDefects}
            />
          )}
        </FindingsGate>
      </Block>
      {latest ? <PackagesSections snapshot={latest} /> : data.latest.kind !== "empty" && <LoadProblem state={data.latest} what="The latest scan" />}
      <Block id="cq-sbom-h" title="Software bill of materials">
        {data.latest.kind === "ready" || data.latest.kind === "empty" ? (
          <SbomDownload repoId={repoId} branch={branch} latest={latest} />
        ) : (
          <p className="text-muted-foreground text-sm">Available when the latest scan has loaded.</p>
        )}
      </Block>
    </div>
  );
}
