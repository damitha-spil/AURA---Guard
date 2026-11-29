// Findings tab: every tool and AI finding saved for this branch, in one list.
import * as React from "react";
import { LoadProblem } from "@/components/app/quality/shared";
import { CheckNotice } from "@/components/app/quality/check-notice";
import { FindingsBrowser } from "@/components/app/quality/findings-browser";
import type { QualityData } from "@/components/app/quality/use-quality-data";
import type { Finding, QualitySnapshot } from "@/lib/code-quality-types";

/**
 * The findings of one branch behind the right load states. With no saved scan and no saved finding the
 * branch is "not scanned", never an empty (clean-looking) list.
 */
export function FindingsGate({ data, children }: { data: QualityData; children: (findings: Finding[], latest: QualitySnapshot | null) => React.ReactNode }) {
  const { findings, latest } = data;
  if (findings.kind !== "ready") return <LoadProblem state={findings} what="The findings" />;
  if (latest.kind === "loading") return <LoadProblem state={latest} what="The latest scan" />;
  if (latest.kind !== "ready" && findings.value.length === 0) return <LoadProblem state={latest} what="The latest scan" />;
  return (
    <>
      {latest.kind === "error" && <LoadProblem state={latest} what="The latest scan" />}
      {children(findings.value, latest.kind === "ready" ? latest.value : null)}
    </>
  );
}

export function FindingsPage({ data, onChanged, onOpenDefects }: { data: QualityData; onChanged: () => void; onOpenDefects: () => void }) {
  return (
    <div className="grid min-w-0 grid-cols-1 gap-4">
      <FindingsGate data={data}>
        {(findings, latest) => (
          <>
            {latest && <CheckNotice snapshot={latest} />}
            <FindingsBrowser
              findings={findings}
              idPrefix="cq-all"
              emptyText="No finding is saved for this branch. Only checks that ran can report findings."
              onChanged={onChanged}
              onOpenDefects={onOpenDefects}
            />
          </>
        )}
      </FindingsGate>
    </div>
  );
}
