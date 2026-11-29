// Download buttons. The engine builds the file, keeps a copy in REO's own folder and says where it is.
import * as React from "react";
import { Download, FileText, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { apiPost } from "@/lib/api";
import { cn } from "@/lib/utils";

const LABEL = { xlsx: "Excel", docx: "Word", csv: "CSV", pdf: "PDF" } as const;

export type DocFormat = "pdf" | "docx";
const DOC_LABEL: Record<DocFormat, string> = { pdf: "PDF", docx: "Word" };

// A verb that asks for something to be made or handed over. Without one, a mention of a PDF is not a request.
const ASKS = /\b(give|make|create|export|download|save|send|write|generate|prepare|convert|turn|put)\b/i;
const PDF_WORD = /\bpdf\b/i;
const WORD_PHRASE = /\b(docx|word (doc|document|file|format|version)|in word|as (a )?word|ms word|microsoft word)\b/i;
const GENERIC = /\b(document|file|download|export)\b/i;

/**
 * The file formats a chat message asks for, or [] when it asks for no file.
 * Only an explicit request counts: "give me this as a PDF" gives PDF; "give me a document" gives both.
 */
export function documentFormats(request: string): DocFormat[] {
  if (!ASKS.test(request)) return [];
  const pdf = PDF_WORD.test(request);
  const word = WORD_PHRASE.test(request);
  if (pdf || word) return [...(pdf ? (["pdf"] as const) : []), ...(word ? (["docx"] as const) : [])];
  return GENERIC.test(request) ? ["pdf", "docx"] : [];
}

/** A short title for the document: the answer's first heading, or its first line. */
export function documentTitle(answer: string): string {
  const lines = answer.split("\n").map((l) => l.trim()).filter(Boolean);
  const first = lines.find((l) => l.startsWith("#")) ?? lines[0] ?? "";
  const clean = first.replace(/[#*_`>]/g, "").replace(/\s+/g, " ").trim();
  return clean ? (clean.length > 80 ? `${clean.slice(0, 77)}...` : clean) : "Answer";
}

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

/** A file card under a chat answer, like a document in Claude: title, kind, and a download button per format. */
export function DocumentCard({ title, formats, body }: { title: string; formats: DocFormat[]; body: Record<string, unknown> }) {
  const [busy, setBusy] = React.useState<DocFormat | null>(null);
  return (
    <div className="bg-muted/40 flex max-w-md items-center gap-3 rounded-2xl border p-3">
      <span className="bg-background flex size-10 shrink-0 items-center justify-center rounded-lg border">
        <FileText className={cn("size-5", formats[0] === "docx" ? "text-blue-600" : "text-red-500")} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{title}</span>
        <span className="text-muted-foreground block text-xs">Document · {formats.map((f) => DOC_LABEL[f]).join(" · ")}</span>
      </span>
      {formats.map((f) => (
        <Button
          key={f}
          type="button"
          variant="ghost"
          size="icon"
          className="size-8 shrink-0"
          disabled={busy !== null}
          aria-label={`Download ${title} as ${DOC_LABEL[f]}`}
          title={`Download as ${DOC_LABEL[f]}`}
          onClick={() => { setBusy(f); void downloadExport({ ...body, format: f }).finally(() => setBusy(null)); }}
        >
          {busy === f ? <Loader2 className="animate-spin" /> : <Download />}
        </Button>
      ))}
    </div>
  );
}

/** The document card for one chat answer, shown only when the request in the message before it asked for a file. */
export function AnswerDocument({ request, answer }: { request: string; answer: string }) {
  const formats = documentFormats(request);
  if (formats.length === 0) return null;
  return <DocumentCard title={documentTitle(answer)} formats={formats} body={{ kind: "answer", text: answer }} />;
}

export function ExportButtons({ body, formats, what, disabled }:{ body: Record<string, unknown>; formats: (keyof typeof LABEL)[]; what: string; disabled?: boolean }) {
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
