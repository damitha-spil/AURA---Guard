// Download buttons. The engine builds the file, keeps a copy in REO's own folder and says where it is.
import * as React from "react";
import { Download } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { apiPost } from "@/lib/api";

const LABEL = { xlsx: "Excel", docx: "Word", csv: "CSV" } as const;

export async function downloadExport(body: Record<string, unknown>): Promise<void> {
  const r = await apiPost<{ filename: string; path: string; base64: string }>("/api/export", body);
  if (!r.ok) return void toast.error(r.error || "Could not make the file.");
  const bytes = Uint8Array.from(atob(r.data.base64), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = r.data.filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  toast.success(`Downloaded. A copy is saved at ${r.data.path}`, { duration: 10_000 });
}

export function ExportButtons({ body, formats, what, disabled }: { body: Record<string, unknown>; formats: (keyof typeof LABEL)[]; what: string; disabled?: boolean }) {
  const [busy, setBusy] = React.useState(false);
  return (
    <>
      {formats.map((f) => (
        <Button key={f} type="button" variant="outline" size="sm" disabled={disabled || busy} aria-label={`Download ${what} as ${LABEL[f]}`} onClick={() => { setBusy(true); void downloadExport({ ...body, format: f }).finally(() => setBusy(false)); }}>
          <Download />
          {LABEL[f]}
        </Button>
      ))}
    </>
  );
}
