// Earlier copies of REO's own files (notes, generated skills, memory), with a confirmed Restore.
import * as React from "react";
import { toast } from "sonner";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { apiGet, apiPost } from "@/lib/api";

interface Point { id: string; area: string; path: string; reason: string; created: string }

export function RestorePoints() {
  const [points, setPoints] = React.useState<Point[] | null>(null);
  const [error, setError] = React.useState("");
  const [target, setTarget] = React.useState<Point | null>(null);
  const load = React.useCallback(async () => {
    const r = await apiGet<{ points?: Point[] }>("/api/restore-points");
    if (r.ok && Array.isArray(r.data.points)) setPoints(r.data.points);
    else setError(r.error || "Could not read restore points.");
  }, []);
  React.useEffect(() => { void load(); }, [load]);
  async function restore(p: Point) {
    const r = await apiPost(`/api/restore-points/${p.id}/restore`, {});
    if (!r.ok) return void toast.error(r.error || "Could not restore.");
    toast.success(`Restored ${p.path}`);
    void load();
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm">Restore points</CardTitle>
        <CardDescription>REO keeps a copy before it changes or deletes its own notes, generated skills or memory. The newest 50 are kept. Other repositories are never touched.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-2 text-xs">
        {error && <p role="alert" className="text-destructive">{error}</p>}
        {points?.length === 0 && <p className="text-muted-foreground">No copies yet.</p>}
        {points?.map((p) => (
          <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 border-b pb-2 last:border-0">
            <span className="min-w-0 flex-1 break-all">{p.area}/{p.path} <span className="text-muted-foreground">({p.reason}, {new Date(p.created).toLocaleString()})</span></span>
            <Button type="button" size="sm" variant="outline" onClick={() => setTarget(p)}>Restore</Button>
          </div>
        ))}
      </CardContent>
      <AlertDialog open={target !== null} onOpenChange={(o) => !o && setTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Restore this copy?</AlertDialogTitle>
            <AlertDialogDescription className="break-all">{target?.area}/{target?.path} goes back to how it was. What is there now is copied first.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => { if (target) void restore(target); setTarget(null); }}>Restore</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
