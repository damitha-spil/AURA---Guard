import * as React from "react";
import { ChevronRight, Folder, FolderGit2, HardDrive, Home, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { apiGet } from "@/lib/api";
import type { FolderListing } from "@/lib/repos";
import { cn } from "@/lib/utils";

/** Pick a folder on this PC with the same read-only folder listing the Add repository dialog uses. */
export function FolderPicker({ open, start, onClose, onPick }: {
  open: boolean;
  start?: string;
  onClose: () => void;
  onPick: (path: string) => void;
}) {
  const [at, setAt] = React.useState<string>(start ?? "");
  const [listing, setListing] = React.useState<FolderListing | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);

  React.useEffect(() => { if (open) setAt(start ?? ""); }, [open, start]);

  React.useEffect(() => {
    if (!open) return;
    let alive = true;
    setLoading(true);
    setError(null);
    apiGet<FolderListing>(`/api/repos/browse?path=${encodeURIComponent(at)}`).then((r) => {
      if (!alive) return;
      setLoading(false);
      if (r.ok && r.data) setListing(r.data);
      else setError(r.error || "This folder could not be listed.");
    });
    return () => { alive = false; };
  }, [open, at]);

  const here = listing?.path ?? null;

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Choose a folder</DialogTitle>
          <DialogDescription className="break-all font-mono text-xs">{here ?? "Places on this PC"}</DialogDescription>
        </DialogHeader>
        <div className="flex max-h-80 min-w-0 flex-col gap-1 overflow-y-auto">
          {loading && <p className="text-muted-foreground flex items-center gap-2 text-xs"><Loader2 className="size-3.5 animate-spin" />Reading the folder…</p>}
          {error && <p className="text-destructive text-xs">{error}</p>}
          {!loading && listing && (
            <>
              {listing.parent !== null && here && (
                <Row icon={<Folder className="size-4" />} label=".. (up one folder)" onOpen={() => setAt(listing.parent ?? "")} />
              )}
              {!here && listing.suggestions.map((s) => (
                <Row key={s.path} icon={s.kind === "drive" ? <HardDrive className="size-4" /> : <Home className="size-4" />} label={s.name} hint={s.path} onOpen={() => setAt(s.path)} />
              ))}
              {listing.entries.map((e) => (
                <Row key={e.path} icon={e.isGit ? <FolderGit2 className="text-primary size-4" /> : <Folder className="size-4" />} label={e.name} hint={e.isGit ? "git repository" : undefined}
                  onOpen={() => setAt(e.path)} onPick={e.isGit ? () => onPick(e.path) : undefined} />
              ))}
              {here && listing.entries.length === 0 && <p className="text-muted-foreground text-xs">No folders inside.</p>}
              {listing.truncated && <p className="text-muted-foreground text-xs">Only the first folders are shown.</p>}
            </>
          )}
        </div>
        <DialogFooter className="gap-2">
          {here && !listing?.isGit && <p className="text-muted-foreground mr-auto self-center text-xs">This folder is not a git repository.</p>}
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
          <Button type="button" size="sm" disabled={!here} onClick={() => here && onPick(here)}>Use this folder</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Row({ icon, label, hint, onOpen, onPick }: { icon: React.ReactNode; label: string; hint?: string; onOpen: () => void; onPick?: () => void }) {
  return (
    <div className="hover:bg-muted flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5">
      <button type="button" className={cn("flex min-w-0 flex-1 items-center gap-2 text-left text-sm")} onClick={onOpen}>
        {icon}
        <span className="min-w-0 truncate">{label}</span>
        {hint && <span className="text-muted-foreground min-w-0 truncate text-xs">{hint}</span>}
        <ChevronRight className="text-muted-foreground ml-auto size-3.5 shrink-0" />
      </button>
      {onPick && <Button type="button" size="sm" variant="outline" className="h-7 shrink-0 text-xs" onClick={onPick}>Use</Button>}
    </div>
  );
}
