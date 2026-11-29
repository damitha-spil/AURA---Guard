// Says which checks did not fully run, so a short or empty findings list is not read as clean.
import { reasonNotes, unfinishedChecks, type QualitySnapshot } from "@/lib/code-quality-types";
import { PartialMark, StatusBadge } from "@/components/app/quality/shared";

export function CheckNotice({ snapshot, ids }: { snapshot: QualitySnapshot; ids?: readonly string[] }) {
  const open = unfinishedChecks(snapshot, ids);
  if (open.length === 0 && !snapshot.truncated) return null;
  return (
    <div className="grid min-w-0 gap-2 rounded-xl border border-amber-500/60 p-3 text-sm">
      <p className="font-medium">This list may be missing findings. An empty or short list does not mean the code is clean.</p>
      {snapshot.truncated && (
        <p>
          <PartialMark why="the scan was truncated" />
        </p>
      )}
      <ul className="grid gap-1.5">
        {open.map((a) => (
          <li key={a.id} className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="font-mono text-xs">{a.id}</span>
            <StatusBadge status={a.status} />
            {a.notes.length > 0 && <span className="text-muted-foreground min-w-0 text-xs break-words">{reasonNotes(a.notes).join(" ")}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}
