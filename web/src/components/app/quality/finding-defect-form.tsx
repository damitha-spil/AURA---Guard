// A person files a finding as a defect. When the severity is unknown the person must choose one.
import * as React from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { apiPost } from "@/lib/api";
import { defectSeverityFor, SEVERITY_WORD, type DefectSeverity, type Finding } from "@/lib/code-quality-types";

const DEFECT_SEVERITIES: readonly DefectSeverity[] = ["critical", "high", "medium", "low"];

export function FindingDefectForm({ finding, onOpenDefects }: { finding: Finding; onOpenDefects: () => void }) {
  const [severity, setSeverity] = React.useState<DefectSeverity | "">(defectSeverityFor(finding) ?? "");
  const [busy, setBusy] = React.useState(false);
  const [filed, setFiled] = React.useState<string | null>(null);
  const [problem, setProblem] = React.useState<string | null>(null);

  async function file(e: React.FormEvent) {
    e.preventDefault();
    if (!severity) return;
    setBusy(true);
    setProblem(null);
    const r = await apiPost<{ defect?: { id: string; recurrenceCount?: number } }>(`/api/code-quality/findings/${encodeURIComponent(finding.id)}/defect`, {
      repoId: finding.repoId,
      // The stored history key, so the engine looks in the same list this finding came from.
      branch: finding.branch,
      severity,
    });
    setBusy(false);
    if (!r.ok || !r.data.defect) return setProblem(r.error || "The defect could not be filed.");
    const d = r.data.defect;
    setFiled((d.recurrenceCount ?? 1) > 1 ? `Added to the existing defect ${d.id}.` : `Filed as defect ${d.id}.`);
  }

  return (
    <form onSubmit={(e) => void file(e)} className="grid gap-2 rounded-lg border p-3">
      <h3 className="text-sm font-medium">File as a defect</h3>
      {finding.severity === "unknown" && <p className="text-muted-foreground text-xs">The severity is unknown, so you must choose one. REO does not guess it.</p>}
      <div className="grid gap-1">
        <Label htmlFor="cq-defect-sev" className="text-xs">
          Defect severity
        </Label>
        <Select value={severity} onValueChange={(v) => setSeverity(v as DefectSeverity)}>
          <SelectTrigger id="cq-defect-sev" className="w-full">
            <SelectValue placeholder="Choose a severity" />
          </SelectTrigger>
          <SelectContent>
            {DEFECT_SEVERITIES.map((s) => (
              <SelectItem key={s} value={s}>
                {SEVERITY_WORD[s]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" variant="outline" disabled={busy || !severity || filed !== null}>
          File defect
        </Button>
        {filed && (
          <>
            <span role="status" className="text-sm break-all">
              {filed}
            </span>
            <Button type="button" size="sm" variant="ghost" onClick={onOpenDefects}>
              Open Defects
            </Button>
          </>
        )}
      </div>
      {problem && (
        <p role="alert" className="text-destructive text-sm break-words">
          {problem}
        </p>
      )}
    </form>
  );
}
