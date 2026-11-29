// A person changes a finding's status. "Fixed" is not offered: only a later scan can set it.
import * as React from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { apiPatch } from "@/lib/api";
import {
  SETTABLE_STATUSES,
  STATUS_WORD,
  statusNeedsReason,
  type Finding,
  type FindingPatchRequest,
  type SettableStatus,
} from "@/lib/code-quality-types";

/** Matches REASON_MAX in engine/src/quality/findings.ts. */
const REASON_MAX = 500;

export function FindingStatusForm({ finding, onChanged }: { finding: Finding; onChanged: () => void }) {
  const [status, setStatus] = React.useState<SettableStatus | "">(finding.status === "fixed" ? "" : finding.status);
  const [reason, setReason] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [problem, setProblem] = React.useState<string | null>(null);
  const needsReason = status !== "" && statusNeedsReason(status);
  // The same status may be saved again with a new reason, so a wrong reason can be corrected.
  const blocked =
    status === "" || (status === finding.status && !reason.trim())
      ? "Choose a different status, or write a new reason."
      : needsReason && !reason.trim()
        ? "Write a reason first."
        : null;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (blocked || status === "") return;
    setBusy(true);
    setProblem(null);
    const body: FindingPatchRequest = {
      repoId: finding.repoId,
      // The stored history key, so only the copy shown here changes.
      branch: finding.branch,
      status,
      ...(reason.trim() ? { reason: reason.trim() } : {}),
    };
    const r = await apiPatch<{ finding?: Finding }>(`/api/code-quality/findings/${encodeURIComponent(finding.id)}`, body);
    setBusy(false);
    if (!r.ok || !r.data.finding) return setProblem(r.error || "The status could not be saved.");
    setReason("");
    toast.success(`Status saved: ${STATUS_WORD[status]}.`);
    onChanged();
  }

  return (
    <form onSubmit={(e) => void save(e)} className="grid gap-2 rounded-lg border p-3">
      <h3 className="text-sm font-medium">Change status</h3>
      <div className="grid gap-1">
        <Label htmlFor="cq-status" className="text-xs">
          New status
        </Label>
        <Select value={status} onValueChange={(v) => setStatus(v as SettableStatus)}>
          <SelectTrigger id="cq-status" className="w-full">
            <SelectValue placeholder="Choose a status" />
          </SelectTrigger>
          <SelectContent>
            {SETTABLE_STATUSES.map((s) => (
              <SelectItem key={s} value={s}>
                {STATUS_WORD[s]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-muted-foreground text-xs">Fixed cannot be chosen. It is set only when a later scan measures the same place and no longer finds it.</p>
      </div>
      <div className="grid gap-1">
        <Label htmlFor="cq-reason" className="text-xs">
          Reason{needsReason ? " (required)" : " (optional)"}
        </Label>
        <Textarea id="cq-reason" value={reason} maxLength={REASON_MAX} required={needsReason} aria-required={needsReason} onChange={(e) => setReason(e.target.value)} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={busy || blocked !== null}>
          Save status
        </Button>
        {blocked && <span className="text-muted-foreground text-xs">{blocked}</span>}
      </div>
      {problem && (
        <p role="alert" className="text-destructive text-sm break-words">
          {problem}
        </p>
      )}
    </form>
  );
}
