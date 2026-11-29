// Scan button, network scanner choices, progress and cancel. The engine asks the owner to confirm a network
// scan through the shared confirm dialog; this panel only starts the scan and shows what the engine reports.
import * as React from "react";
import { Ban, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { NETWORK_SCANNERS, type ScanState } from "@/lib/code-quality-types";
import { refLabel } from "@/lib/repos";
import { Busy, StatusBadge } from "@/components/app/quality/shared";

function Steps({ steps }: { steps: ScanState["steps"] }) {
  if (steps.length === 0) return null;
  return (
    <ol className="grid gap-1 text-xs" aria-label="Scan steps finished" aria-live="polite">
      {steps.map((s, i) => (
        <li key={`${s.engine}-${i}`} className="flex flex-wrap items-center gap-2">
          <span className="font-mono">{s.engine}</span>
          <StatusBadge status={s.status} />
        </li>
      ))}
    </ol>
  );
}

/** Mounted with the selection as its key, so the network choices go back to off on every switch. */
export function ScanPanel({
  scan,
  isThisSelection,
  onStart,
  onCancel,
}: {
  /** The latest scan started in this window, or null. */
  scan: ScanState | null;
  /** True when that scan is for the selected repo and branch. */
  isThisSelection: boolean;
  onStart: (network: { semgrep: boolean; osv: boolean }) => void;
  onCancel: () => void;
}) {
  const [network, setNetwork] = React.useState({ semgrep: false, osv: false });
  const running = scan?.running === true;
  const mine = isThisSelection ? scan : null;
  return (
    <section aria-labelledby="cq-scan-heading" className="grid gap-3 rounded-xl border p-4">
      <h2 id="cq-scan-heading" className="text-sm font-semibold">
        Scan this branch
      </h2>
      <p className="text-muted-foreground text-sm">
        The default scan does not use the network. It reads the code and manifests on this PC and saves a new snapshot. While Semgrep and OSV are off they
        are skipped, so the gate cannot pass. Some checks read the working folder: for a branch they run only when it is checked out with no changes.
      </p>
      <fieldset className="grid gap-2">
        <legend className="text-muted-foreground mb-1 text-xs">Network scanners (off by default; you confirm before anything runs)</legend>
        {NETWORK_SCANNERS.map((n) => (
          <div key={n.id} className="flex items-start gap-2">
            <Checkbox
              id={`cq-net-${n.id}`}
              checked={network[n.id]}
              disabled={running}
              aria-describedby={`cq-net-${n.id}-about`}
              onCheckedChange={(v) => setNetwork((prev) => ({ ...prev, [n.id]: v === true }))}
            />
            <div className="grid min-w-0 gap-0.5">
              <Label htmlFor={`cq-net-${n.id}`} className="text-sm font-medium">
                Use {n.label}
              </Label>
              <span id={`cq-net-${n.id}-about`} className="text-muted-foreground text-xs">
                {n.sentence}
              </span>
            </div>
          </div>
        ))}
      </fieldset>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" onClick={() => onStart(network)} disabled={running}>
          <Play aria-hidden="true" />
          Scan now
        </Button>
        {running && (
          <Button type="button" variant="outline" onClick={onCancel} disabled={scan.cancelled}>
            <Ban aria-hidden="true" />
            Cancel scan
          </Button>
        )}
      </div>
      {running && (
        <div className="grid gap-1.5">
          <Busy text={isThisSelection ? "Scanning this branch" : `A scan of ${scan.repoId}, ${refLabel(scan.branch)} is running. Only one scan runs at a time.`} />
          {mine && <Steps steps={mine.steps} />}
        </div>
      )}
      {!running && mine?.message && (
        <p role="status" className="text-sm">
          {mine.message}
        </p>
      )}
      {!running && mine?.error && (
        <p role="alert" className="text-destructive text-sm break-words">
          {mine.error}
        </p>
      )}
    </section>
  );
}
