// The detail panel of one finding: what was reported, then the two things a person can do with it.
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { CATEGORY_WORD, confidenceText, STATUS_WORD, timeText, type Finding } from "@/lib/code-quality-types";
import { SeverityBadge, SourceBadge } from "@/components/app/quality/finding-badges";
import { FindingStatusForm } from "@/components/app/quality/finding-status-form";
import { FindingDefectForm } from "@/components/app/quality/finding-defect-form";

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-0.5 sm:grid-cols-[8rem_1fr]">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}

function Text({ title, text, code }: { title: string; text: string; code?: boolean }) {
  return (
    <div className="grid gap-1">
      <h3 className="text-sm font-medium">{title}</h3>
      {code ? (
        <pre className="bg-muted max-h-64 overflow-auto rounded-md p-3 font-mono text-xs break-words whitespace-pre-wrap">{text}</pre>
      ) : (
        <p className="text-sm break-words whitespace-pre-wrap">{text}</p>
      )}
    </div>
  );
}

function Facts({ f }: { f: Finding }) {
  return (
    <dl className="grid gap-2 text-sm">
      <Row label="Severity">
        <SeverityBadge severity={f.severity} />
      </Row>
      <Row label="Confidence">{confidenceText(f.confidence)}</Row>
      <Row label="Source">
        <SourceBadge finding={f} />
      </Row>
      <Row label="Category">{CATEGORY_WORD[f.category]}</Row>
      <Row label="Status">
        {STATUS_WORD[f.status]}
        {f.reopened ? " (came back after being fixed)" : ""}
        {f.statusReason ? `. Reason: ${f.statusReason}` : ""}
      </Row>
      <Row label="File">
        {f.file ? (
          <span className="font-mono text-xs break-all">
            {f.file}
            {f.line ? `:${f.line}` : ""}
            {f.endLine && f.endLine !== f.line ? ` to ${f.endLine}` : ""}
          </span>
        ) : (
          "No file given"
        )}
      </Row>
      <Row label="Rule">{f.ruleId ?? "No rule id"}</Row>
      <Row label="Tool version">{f.toolVersion ?? (f.sourceKind === "model" ? "Not a tool" : "Unknown, so a later scan cannot mark it fixed")}</Row>
      {f.alsoReportedBy.length > 0 && (
        <Row label="Also reported by">
          {f.alsoReportedBy.join(", ")}
          {f.contributorsCapped ? " and more" : ""}
        </Row>
      )}
      <Row label="First seen">{timeText(f.firstSeen)}</Row>
      <Row label="Last seen">{timeText(f.lastSeen)}</Row>
    </dl>
  );
}

export function FindingDetail({
  finding,
  onClose,
  onChanged,
  onOpenDefects,
}: {
  finding: Finding | null;
  onClose: () => void;
  onChanged: () => void;
  onOpenDefects: () => void;
}) {
  return (
    <Sheet open={finding !== null} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-xl">
        {finding && (
          <>
            <SheetHeader className="pr-14">
              <SheetTitle className="break-words">{finding.title}</SheetTitle>
              <SheetDescription>
                {finding.sourceKind === "model"
                  ? "An AI suggestion. Check it before acting. It advises only and does not change the gate."
                  : "Reported by a tool. It is a claim to check, not a confirmed defect."}
              </SheetDescription>
            </SheetHeader>
            <div key={finding.id} className="grid gap-5 px-6 pb-6">
              <Facts f={finding} />
              <Text title="What was reported" text={finding.description || "No description given."} />
              {finding.evidence && <Text title="Evidence" text={finding.evidence} code />}
              {finding.recommendation && <Text title="Suggested fix (not applied)" text={finding.recommendation} />}
              <FindingStatusForm finding={finding} onChanged={onChanged} />
              <FindingDefectForm finding={finding} onOpenDefects={onOpenDefects} />
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
