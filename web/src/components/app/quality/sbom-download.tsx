// Downloads the CycloneDX SBOM of the latest scan. When there is none, the button is off and says why.
import * as React from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { apiGet } from "@/lib/api";
import { sbomBlockReason, type QualitySnapshot } from "@/lib/code-quality-types";
import { PartialMark } from "@/components/app/quality/shared";

function save(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function SbomDownload({ repoId, branch, latest }: { repoId: string; branch: string; latest: QualitySnapshot | null }) {
  const [busy, setBusy] = React.useState(false);
  const [note, setNote] = React.useState<{ bad: boolean; text: string } | null>(null);
  const blocked = sbomBlockReason(latest);

  async function download() {
    setBusy(true);
    setNote(null);
    const r = await apiGet<{ sbom?: unknown }>(`/api/code-quality/sbom?repoId=${encodeURIComponent(repoId)}&branch=${encodeURIComponent(branch)}`);
    setBusy(false);
    if (!r.ok || !r.data.sbom) return setNote({ bad: true, text: r.error || "The SBOM could not be made." });
    save(`sbom-${repoId}.cdx.json`, JSON.stringify(r.data.sbom, null, 2));
    setNote({ bad: false, text: "SBOM downloaded." });
  }

  return (
    <div className="grid justify-items-start gap-2">
      <Button type="button" variant="outline" disabled={busy || blocked !== null} aria-describedby="cq-sbom-about" onClick={() => void download()}>
        <Download aria-hidden="true" />
        Download SBOM (CycloneDX)
      </Button>
      <p id="cq-sbom-about" className="text-muted-foreground text-xs">
        {blocked ?? "Lists the packages read from the lock files in the latest scan."}
      </p>
      {!blocked && latest?.packages.status !== "measured" && <PartialMark why="the SBOM may miss packages" />}
      {note && (
        <p role={note.bad ? "alert" : "status"} className={note.bad ? "text-destructive text-sm" : "text-sm"}>
          {note.text}
        </p>
      )}
    </div>
  );
}
